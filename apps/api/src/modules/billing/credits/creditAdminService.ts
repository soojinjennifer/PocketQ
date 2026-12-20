import type { CreditAdjustResponse, CreditRefundKind, CreditRefundQuoteResponse, CreditRefundResponse } from "shared-types";
import type { CreditOrderRecord, CreditOrderRepository, CreditRefundRecord } from "../../../infrastructure/persistence/creditOrderRepository";
import type { CreditRepository } from "../../../infrastructure/persistence/creditRepository";
import { isTossCredentialError, sumDoneCancels, TossApiError, TossNetworkError, TOSS_MAYBE_PROCESSED_CODES, type TossPayment } from "../../../infrastructure/payments/toss/tossClient";
import type { TossPaymentClient, TossPaymentClientFactory } from "../../../infrastructure/payments/toss/tossPaymentClient";
import { AppError } from "../../../shared/errors/AppError";
import type { AuthenticatedUser } from "../../../shared/types/auth-user";
import { maskForLog } from "../maskers";
import { billingAlert } from "../opsAlert";
import type { CreditAutoRemainder } from "./creditAutoRemainder";
import type { CreditPaymentConfigResult } from "./creditPaymentConfig";
import { quoteCreditRefund, toQuoteResponse, type CreditRefundQuote } from "./creditRefundRules";

/**
 * 관리자 크레딧 조정·충전 환불(C2, L1 §6B.7·§6B.8, docs/API_SPEC.md "관리자 — /admin/billing/credits/*"). 인증은 라우터(3중).
 *
 * 환불 견적은 서버가 계산하고(D-5, `creditRefundRules`) 관리자는 확인만 한다. 금액을 관리자가 정하는 것은 `claim`뿐이다.
 * 환불 절차: RPC `credit_refund_request`(검증 + 회수할 수량만 `refund_hold`) → 토스 취소(Idempotency-Key = 서버 값 `crf_{refundId}`,
 * 관리자 idempotencyKey는 우리 쪽 멱등에만 쓴다)
 * → RPC `credit_refund_apply`(done: 원장 `refund`·주문 canceled/partial_canceled, 거절: `refund_release`로 복구).
 * 응답 유실은 unknown — tick이 같은 키로 다시 보낸다(토스 멱등키 15일 → 생성 뒤 14일 안까지, 그 뒤는 알림).
 */

export const CREDIT_REFUND_RESEND_DEADLINE_MS = 14 * 24 * 60 * 60 * 1000;
/** 관리자 요청이 아직 토스를 부르는 중일 수 있어 requested는 이 시간이 지난 뒤에만 tick이 다시 보낸다. */
export const CREDIT_REFUND_RESEND_GRACE_MS = 2 * 60 * 1000;
const CANCEL_REASON = "크레딧 충전 환불";
/** "이미 취소됨·취소 가능 금액 없음" 계열 — 우리 취소가 이미 반영됐을 수 있어 거절 확정으로 보지 않는다. */
const CANCEL_AMBIGUOUS_CODES: ReadonlySet<string> = new Set(["ALREADY_CANCELED_PAYMENT", "NOT_CANCELABLE_AMOUNT", "ALREADY_REFUND_PAYMENT"]);

export interface CreditAdjustInput {
  userId: string;
  delta: number;
  kind: "paid" | "bonus";
  reason: string;
  idempotencyKey: string;
}

export interface CreditRefundQuoteInput {
  orderId: string;
  kind: CreditRefundKind;
  requestedAt?: string;
}

export interface CreditRefundInput {
  orderId: string;
  kind: CreditRefundKind;
  requestedAt: string;
  expectedAmount?: number;
  amount?: number;
  reclaim?: { paidCredits: number; bonusCredits: number };
  reason: string;
  idempotencyKey: string;
}

export interface CreditAdminService {
  adjust(admin: AuthenticatedUser, input: CreditAdjustInput): Promise<CreditAdjustResponse>;
  quote(admin: AuthenticatedUser, input: CreditRefundQuoteInput): Promise<CreditRefundQuoteResponse>;
  refund(admin: AuthenticatedUser, input: CreditRefundInput): Promise<CreditRefundResponse>;
  /** tick: 미확정(requested·unknown) 충전 환불을 같은 키로 다시 보내 확정한다. 처리한 건수. */
  retryOpenRefunds(limit: number): Promise<number>;
}

export interface CreditAdminDeps {
  credits: Pick<CreditRepository, "adminAdjust">;
  orders: CreditOrderRepository;
  paymentConfig: CreditPaymentConfigResult;
  paymentFactory: TossPaymentClientFactory;
  clock: () => Date;
  /** 남은 금액 자동 취소(kind auto_remainder) 재전송. 없으면 그 행은 건너뛴다. */
  autoRemainder?: CreditAutoRemainder;
}

function orderNotFound(): AppError {
  return new AppError("credit_order_not_found", "충전 주문을 찾지 못했어요.", 404);
}

function logAdmin(fields: Record<string, unknown>): void {
  console.info(`[billing-admin] ${JSON.stringify(fields)}`);
}

export function createCreditAdminService({ credits, orders, paymentConfig, paymentFactory, clock, autoRemainder }: CreditAdminDeps): CreditAdminService {
  function toss(): TossPaymentClient {
    if (!paymentConfig.ok) {
      console.error(`[creditAdmin] 일반결제 키 설정이 없어 토스 취소를 부를 수 없습니다(${paymentConfig.reason})`);
      throw new AppError("billing_provider_error", "결제 서비스 설정을 확인해 주세요.", 502);
    }
    return paymentFactory(paymentConfig.config.secretKey);
  }

  async function loadQuote(order: CreditOrderRecord, kind: CreditRefundKind, requestedAt: Date): Promise<{ quote: CreditRefundQuote; response: CreditRefundQuoteResponse }> {
    const [lots, refunds] = await Promise.all([orders.getOrderLots(order.id), orders.listRefunds(order.id)]);
    const refundInProgress = refunds.some((r) => r.status === "requested" || r.status === "unknown");
    const quote = quoteCreditRefund({ order, lots, kind, requestedAt, refundInProgress });
    return { quote, response: toQuoteResponse(order, lots, kind, requestedAt, quote) };
  }

  function parseRequestedAt(raw: string, order: CreditOrderRecord): Date {
    const requestedAt = new Date(raw);
    const now = clock();
    if (Number.isNaN(requestedAt.getTime()) || requestedAt.getTime() > now.getTime() || (order.paidAt !== null && requestedAt.getTime() < order.paidAt.getTime())) {
      throw new AppError("validation_error", "requestedAt은 충전 시각 이후, 지금 이전이어야 합니다.", 400, { field: "requestedAt" });
    }
    return requestedAt;
  }

  async function responseFor(refund: CreditRefundRecord, orderStatus?: CreditOrderRecord["status"]): Promise<CreditRefundResponse> {
    const status = refund.status === "requested" ? "unknown" : refund.status;
    const currentStatus = orderStatus ?? (await orders.getOrderByUuid(refund.creditOrderId))?.status ?? "paid";
    return {
      refundId: refund.id,
      status,
      refundedAmount: status === "done" ? refund.refundAmount : 0,
      reclaimed: status === "failed" ? { paidCredits: 0, bonusCredits: 0 } : { paidCredits: refund.reclaimedPaid, bonusCredits: refund.reclaimedBonus },
      orderStatus: currentStatus,
      ...(status === "failed" && refund.tossCode ? { details: { code: refund.tossCode } } : {}),
    };
  }

  /** 토스 취소 Idempotency-Key: 서버가 만든 값(관리자 입력 키를 토스에 그대로 보내지 않는다). 재전송도 같은 키 — 토스가 첫 결과를 돌려준다(15일). */
  function cancelKey(refund: CreditRefundRecord): string {
    return `crf_${refund.id}`;
  }

  /** 주문 키 모드 ≠ 지금 키 모드면 취소하지 않는다(다른 키로는 그 결제를 취소할 수 없다). */
  function modeMatches(order: CreditOrderRecord, step: string): boolean {
    const mode = paymentConfig.ok ? paymentConfig.config.mode : null;
    if (order.tossMode === mode) return true;
    billingAlert("credit_mode_mismatch", { orderId: order.orderId, code: `${order.tossMode}->${mode ?? "none"}`, step, detail: "충전 환불: 주문 키 모드가 지금 일반결제 키와 다름 — 취소하지 않음" });
    return false;
  }

  /**
   * 토스가 취소를 4xx로 거절했을 때: 바로 되돌리지 않고 결제를 다시 조회한다(재전송·상점관리자 취소와 겹치면 이미 취소됐을 수 있다).
   * - 토스 취소 합계 ≥ 이전 환불 + 이번 금액 → 반영된 것(done)
   * - 토스 취소 합계 = 이전 환불(이번 취소 없음)이고 오류가 "이미 취소" 계열이 아니면 → 거절 확정(failed, `refund_release`)
   * - 그 밖(조회 실패·DONE이 아닌 취소가 있음·금액 애매·"이미 취소"인데 합계가 안 맞음) → unknown 유지 + `credit_refund_unclear`(tick이 같은 키로 다시 본다)
   */
  async function resolveRejected(client: TossPaymentClient, order: CreditOrderRecord, refund: CreditRefundRecord, code: string, resend: boolean): Promise<CreditRefundRecord> {
    const keep = async (why: string) => {
      billingAlert("credit_refund_unclear", { orderId: order.orderId, code, detail: `충전 환불 결과를 확정할 수 없음(${why}) — unknown 유지, 상점관리자에서 확인` });
      const applied = await orders.applyRefund(refund.id, resend ? "resent" : "unknown", code);
      return applied.outcome === "not_found" ? refund : applied.refund;
    };
    let payment: TossPayment;
    try {
      payment = await client.getPayment(order.paymentKey ?? "");
    } catch {
      return keep("재조회 실패");
    }
    // 아직 끝나지 않은 취소(IN_PROGRESS 등)가 있으면 그 결과를 모른다 — 확정·복구하지 않는다(재조회·tick이 다시 본다).
    if ((payment.cancels ?? []).some((c) => c.cancelStatus !== null && c.cancelStatus !== "DONE")) return keep("진행 중인 토스 취소 있음");
    const canceled = sumDoneCancels(payment.cancels);
    if (canceled >= order.refundedAmount + refund.refundAmount) {
      const applied = await orders.applyRefund(refund.id, "done", null);
      return applied.outcome === "not_found" ? refund : applied.refund;
    }
    if (canceled === order.refundedAmount && !CANCEL_AMBIGUOUS_CODES.has(code)) {
      const applied = await orders.applyRefund(refund.id, "failed", code);
      billingAlert("credit_refund_failed", { orderId: order.orderId, code, detail: "충전 환불을 토스가 거절함(재조회로 취소 없음 확인) — 회수한 크레딧은 되돌림, 관리자 확인" });
      return applied.outcome === "not_found" ? refund : applied.refund;
    }
    return keep(`토스 취소 합계 ${canceled}원`);
  }

  /** 토스 취소 1회 + 결과 반영. 자격 오류(키·설정)는 던진다(502) — 환불은 requested로 남아 tick이 다시 보낸다. */
  async function sendCancel(client: TossPaymentClient, order: CreditOrderRecord, refund: CreditRefundRecord, resend: boolean): Promise<CreditRefundRecord> {
    if (!order.paymentKey) throw new Error("credit refund: paymentKey 없음");
    const full = order.refundedAmount === 0 && refund.refundAmount === order.amount;
    try {
      await client.cancelPayment(order.paymentKey, {
        cancelReason: CANCEL_REASON,
        ...(full ? {} : { cancelAmount: refund.refundAmount }),
        idempotencyKey: cancelKey(refund),
      });
    } catch (error) {
      if (error instanceof TossApiError && isTossCredentialError(error)) {
        console.error(`[creditAdmin] 토스 일반결제 키 오류(${error.status} ${error.code}) — 취소가 일어나지 않았습니다`);
        throw new AppError("billing_provider_error", "결제 서비스 설정을 확인해 주세요.", 502);
      }
      const definitive =
        error instanceof TossApiError && error.status >= 400 && error.status < 500 && error.status !== 409 && error.status !== 429 && !TOSS_MAYBE_PROCESSED_CODES.has(error.code);
      if (definitive) return resolveRejected(client, order, refund, error.code, resend);
      const code = error instanceof TossApiError ? error.code : error instanceof TossNetworkError ? error.kind : "unknown";
      if (!(error instanceof TossApiError) && !(error instanceof TossNetworkError)) {
        console.error(`[creditAdmin] 충전 환불 취소 중 예상 밖 오류(order ${order.orderId})`, error instanceof Error ? error.message : "unknown");
      }
      const applied = await orders.applyRefund(refund.id, resend ? "resent" : "unknown", code);
      return applied.outcome === "not_found" ? refund : applied.refund;
    }
    const applied = await orders.applyRefund(refund.id, "done", null);
    return applied.outcome === "not_found" ? refund : applied.refund;
  }

  return {
    async adjust(admin, input) {
      const outcome = await credits.adminAdjust({ ...input, actor: admin.id });
      logAdmin({ admin: maskForLog(admin.id), action: "credit_adjust", user: maskForLog(input.userId), delta: input.delta, kind: input.kind, result: outcome.outcome });
      if (outcome.outcome === "insufficient") {
        throw new AppError("credit_adjust_insufficient", "회수할 크레딧이 모자라요.", 409, { balance: outcome.balance });
      }
      return { result: outcome.outcome === "duplicate" ? "duplicate" : "applied", balance: outcome.balance };
    },

    async quote(admin, input) {
      const order = await orders.getOrder(input.orderId);
      if (!order) throw orderNotFound();
      const requestedAt = input.requestedAt !== undefined ? parseRequestedAt(input.requestedAt, order) : clock();
      const { response } = await loadQuote(order, input.kind, requestedAt);
      logAdmin({ admin: maskForLog(admin.id), action: "credit_refund_quote", orderId: order.orderId, kind: input.kind, allowed: response.allowed, reason: response.reason });
      return response;
    },

    async refund(admin, input) {
      // 본문 형식(종류별 필수·금지 필드)은 판정보다 먼저 본다(400).
      if (input.kind === "claim" && input.amount === undefined) throw new AppError("validation_error", "claim은 amount가 필요합니다.", 400, { field: "amount" });
      if (input.kind !== "claim") {
        if (input.expectedAmount === undefined) throw new AppError("validation_error", "expectedAmount가 필요합니다.", 400, { field: "expectedAmount" });
        if (input.reclaim !== undefined || input.amount !== undefined) {
          throw new AppError("validation_error", "amount·reclaim은 claim에서만 받습니다.", 400, { field: input.reclaim !== undefined ? "reclaim" : "amount" });
        }
      }
      const existing = await orders.getRefundByKey(input.idempotencyKey);
      if (existing) {
        const order = await orders.getOrderByUuid(existing.creditOrderId);
        if (!order || order.orderId !== input.orderId || existing.kind !== input.kind) {
          throw new AppError("conflict", "같은 idempotencyKey가 다른 환불에 쓰였어요.", 409, { reason: "idempotency_key_reused" });
        }
        // 이어 가기: 아직 확정 전이면 같은 키로 다시 보낸다(토스가 첫 결과를 돌려준다).
        if ((existing.status === "requested" || existing.status === "unknown") && modeMatches(order, "credit_refund")) {
          return responseFor(await sendCancel(toss(), order, existing, true));
        }
        return responseFor(existing, order.status);
      }
      const order = await orders.getOrder(input.orderId);
      if (!order) throw orderNotFound();
      if (!modeMatches(order, "credit_refund")) {
        throw new AppError("conflict", "이 주문은 지금 결제 키로 환불할 수 없어요(키 모드가 다름).", 409, { reason: "toss_mode_mismatch", tossMode: order.tossMode });
      }
      const requestedAt = parseRequestedAt(input.requestedAt, order);
      const { quote, response } = await loadQuote(order, input.kind, requestedAt);
      if (!quote.allowed) {
        switch (quote.reason) {
          case "order_not_refundable":
            throw new AppError("conflict", "환불할 수 없는 주문 상태예요.", 409, { reason: "order_not_refundable", status: order.status });
          case "refund_in_progress":
            throw new AppError("refund_in_progress", "이 주문의 환불이 진행 중이에요.", 409);
          case "hold_active":
            throw new AppError("credit_hold_active", "이 주문의 크레딧이 차감 예약 중이에요. 잠시 후 다시 시도해 주세요.", 409);
          default:
            throw new AppError("credit_refund_not_allowed", "환불 조건에 맞지 않아요.", 409, { reason: quote.reason, quote: response });
        }
      }
      let amount: number;
      let reclaimPaid: number;
      let reclaimBonus: number;
      if (input.kind === "claim") {
        amount = input.amount ?? 0;
        reclaimPaid = input.reclaim?.paidCredits ?? 0;
        reclaimBonus = input.reclaim?.bonusCredits ?? 0;
        if (amount > order.amount - order.refundedAmount || reclaimPaid > quote.reclaimPaid || reclaimBonus > quote.reclaimBonus) {
          throw new AppError("credit_refund_exceeds", "환불 금액이나 회수 수량이 남은 양보다 커요.", 409, { quote: response });
        }
      } else {
        amount = quote.amount ?? 0;
        if (input.expectedAmount !== amount) {
          throw new AppError("credit_refund_quote_changed", "환불 견적이 바뀌었어요. 새 견적을 확인해 주세요.", 409, { quote: response });
        }
        reclaimPaid = quote.reclaimPaid;
        reclaimBonus = quote.reclaimBonus;
      }
      const client = toss();
      const lots = response.basis;
      const requested = await orders.requestRefund({
        orderId: order.orderId,
        kind: input.kind,
        amount,
        reclaimPaid,
        reclaimBonus,
        expectPaidRemaining: lots.remainingPaidCredits,
        expectBonusRemaining: lots.remainingBonusCredits,
        requestedAt,
        idempotencyKey: input.idempotencyKey,
        reason: input.reason,
        adminUserId: admin.id,
      });
      switch (requested.outcome) {
        case "key_conflict":
          throw new AppError("conflict", "같은 idempotencyKey가 다른 환불에 쓰였어요.", 409, { reason: "idempotency_key_reused" });
        case "order_not_found":
          throw orderNotFound();
        case "order_not_refundable":
          throw new AppError("conflict", "환불할 수 없는 주문 상태예요.", 409, { reason: "order_not_refundable" });
        case "refund_in_progress":
          throw new AppError("refund_in_progress", "이 주문의 환불이 진행 중이에요.", 409);
        case "hold_active":
          throw new AppError("credit_hold_active", "이 주문의 크레딧이 차감 예약 중이에요. 잠시 후 다시 시도해 주세요.", 409);
        case "quote_changed": {
          const fresh = await loadQuote((await orders.getOrder(order.orderId)) ?? order, input.kind, requestedAt);
          throw new AppError("credit_refund_quote_changed", "환불 견적이 바뀌었어요. 새 견적을 확인해 주세요.", 409, { quote: fresh.response });
        }
        case "exceeds":
          throw new AppError("credit_refund_exceeds", "환불 금액이나 회수 수량이 남은 양보다 커요.", 409);
        case "existing":
        case "requested":
          break;
      }
      const refund = requested.refund;
      const result = refund.status === "requested" || refund.status === "unknown" ? await sendCancel(client, order, refund, requested.outcome === "existing") : refund;
      logAdmin({ admin: maskForLog(admin.id), action: "credit_refund", orderId: order.orderId, kind: input.kind, amount, result: result.status });
      return responseFor(result);
    },

    async retryOpenRefunds(limit) {
      const open = await orders.listOpenRefunds(limit);
      if (open.length === 0) return 0;
      const now = clock().getTime();
      let processed = 0;
      for (const refund of open) {
        const age = now - refund.createdAt.getTime();
        if (age >= CREDIT_REFUND_RESEND_DEADLINE_MS) {
          billingAlert("credit_refund_failed", { orderId: refund.creditOrderId, code: "resend_deadline", detail: "충전 환불 미확정이 14일을 넘김 — 토스 상점관리자에서 확인 후 수동 처리" });
          continue;
        }
        const last = (refund.lastResentAt ?? refund.createdAt).getTime();
        if (now - last < CREDIT_REFUND_RESEND_GRACE_MS) continue;
        const order = await orders.getOrderByUuid(refund.creditOrderId);
        if (!order) continue;
        try {
          // 지급 전 일부 취소 결제의 남은 금액 자동 취소 — 전용 경로(키 cra_, 매번 토스 재조회로 금액 확인, 모드 검사 포함).
          if (refund.kind === "auto_remainder") {
            if (!autoRemainder) continue;
            const result = await autoRemainder.retry(toss(), order, refund);
            if (result.status === "done" || result.status === "failed") processed += 1;
            continue;
          }
          if (!modeMatches(order, "credit_refund_retry")) continue;
          const result = await sendCancel(toss(), order, refund, true);
          if (result.status === "done" || result.status === "failed") processed += 1;
        } catch (error) {
          console.error(`[creditAdmin] 충전 환불 재전송 실패(order ${order.orderId})`, error instanceof Error ? error.message : "unknown");
          break; // 키 오류면 나머지도 같다.
        }
      }
      return processed;
    },
  };
}
