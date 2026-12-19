import type { AdminRefundResponse } from "shared-types";
import type {
  ApplyRefundResult,
  BillingOpsRepository,
  OpenRefund,
  OrderDetail,
  RefundEntitlementAction,
} from "../../infrastructure/persistence/billingOpsRepository";
import type { TossClientFactory } from "../../infrastructure/payments/toss/resolveTossClient";
import { sanitizeTossPayment } from "../../infrastructure/payments/toss/sanitizeTossPayment";
import { TOSS_MAYBE_PROCESSED_CODES, TossApiError, TossNetworkError, sumDoneCancels, type TossClient, type TossPayment } from "../../infrastructure/payments/toss/tossClient";
import { AppError } from "../../shared/errors/AppError";
import type { AuthenticatedUser } from "../../shared/types/auth-user";
import type { CheckoutConfigResult } from "./checkoutAvailability";
import { maskForLog } from "./maskers";
import { billingAlert } from "./opsAlert";
import { isRevokePastPeriod, REVOKE_DOWNGRADED_CODE, REVOKE_PAST_PERIOD_MESSAGE } from "./refundRules";

/**
 * 환불(토스 결제 취소). 금액 자동 계산·청약철회 기간 판정은 하지 않는다(L1 Q2 = 관리자 수동 환불, 결제 3-3 확정):
 *   금액은 관리자가 약관 v1.2 환불 조항을 보고 정한다. 절차는 docs/DEPLOYMENT.md "런북: 관리자 수동 환불(Q2)".
 * - 관리자 수동 환불: 금액(없으면 남은 전액)·권한 조정(revoke_now / keep_until_period_end / none)을 관리자가 정한다. UI 없음.
 *   revoke_now는 구독의 현재 기간 주문에만(지난 기간 주문은 409, 3-3 D5 — refundRules.ts).
 *   판정 순서는 RPC `billing_request_refund`와 같다: 같은 키 기존 환불(existing) → 주문 없음 → 환불 불가 상태 → 지난 기간 revoke_now
 *   → 진행 중 환불(in_progress) → 금액 초과. 서버 사전 검사도 같은 키 기존 환불·환불 불가 상태면 건너뛴다(RPC가 답하게 둔다).
 *   요청 때는 현재 기간이었는데 미확정인 사이 갱신돼 지난 기간이 된 revoke_now는 적용 단계에서 none으로 낮추고 알린다(QA M1, REVOKE_DOWNGRADED_CODE).
 * - 중복 승인(duplicate) 자동 전액 취소: 구독은 바꾸지 않는다(entitlement none).
 *
 * 멱등·잠금: `billing_request_refund` RPC가 주문을 잠그고 남은 금액·진행 중 환불(requested·unknown = 주문별 잠금)을 확인한다.
 * 토스 취소 요청의 Idempotency-Key = idempotency_key(토스: 같은 키 15일 동안 첫 응답 재생, 처리 중이면 409 IDEMPOTENT_REQUEST_PROCESSING).
 *
 * 미확정(requested·unknown) 환불 규칙(결제 3-2 §1.1 — 3-1의 "30분 뒤 해제"를 대체):
 * - **같은 Idempotency-Key로 다시 보낸다.** body는 저장된 amount·reason 그대로. 주체는 tick(생성 2분 뒤부터, next_check_at 도래)과
 *   같은 키 관리자 재호출. 같은 키라 토스가 한 번만 처리한다 → 늦게 반영되는 부분환불로 인한 과환불이 구조적으로 없다.
 * - 결과: 성공 → done. 409·429·타임아웃·네트워크·"처리됐을 수 있음" 코드 → unknown 유지 + 백오프(10분 → 30분 → 2시간 → 6시간 → 24시간).
 *   4xx 확정 거절 → 먼저 조회(이미 취소됐으면 done, 아니면 failed). 같은 5xx가 3회 이어지면 조회해서 취소가 없으면
 *   failed(`REPLAY_SERVER_ERROR`) + `refund_replay_stuck`(이 경우에만 런북이 새 키를 안내한다).
 * - 최종 기한: 생성 14일 뒤(멱등키 유효 15일 안)에는 다시 보내지 않고 조회 → 반영 없으면 failed(`UNRESOLVED_EXPIRED`) + `refund_unresolved_expired` 1회
 *   (조회 자체가 실패하면 unknown으로 두고 다음 tick이 조회만 다시 한다).
 *   그 뒤 토스에 취소가 늦게 나타나면 일일 대조가 같은 금액의 이 행을 done으로 맞춘다(late_refund_matched).
 * - 동시성: 토스 키가 요청을 직렬화하고, `billing_apply_refund`가 requested·unknown일 때만 전이하므로 한 번만 반영·알림한다(applied 조건).
 *   중복 자동 취소의 실패는 duplicate_refund_failed 1건으로 합친다(3-2a §5).
 */
/** 대사가 미확정 환불을 다시 보는 최소 나이(막 만든 요청은 그 요청이 처리 중이다). */
export const REFUND_RECHECK_MIN_AGE_MS = 2 * 60 * 1000;
/** 재전송 백오프: n번째 재전송이 결과를 못 받으면 다음 재전송까지 기다리는 시간(마지막 값 반복). */
export const REFUND_RESEND_BACKOFF_MS: readonly number[] = [10 * 60_000, 30 * 60_000, 2 * 60 * 60_000, 6 * 60 * 60_000, 24 * 60 * 60_000];
/** 생성 뒤 이 기간이 지나면 다시 보내지 않고 해제한다(토스 멱등키 유효 15일보다 하루 짧게). */
export const REFUND_RESEND_DEADLINE_MS = 14 * 24 * 60 * 60 * 1000;
/** 같은 5xx 코드가 이만큼 이어지면 조회로 판정한다. */
export const REFUND_SAME_SERVER_ERROR_LIMIT = 3;
export const UNRESOLVED_EXPIRED_CODE = "UNRESOLVED_EXPIRED";
export const REPLAY_SERVER_ERROR_CODE = "REPLAY_SERVER_ERROR";
export const DUPLICATE_REFUND_FAILED_ATTENTION = "duplicate_refund_failed";
/** RPC billing_request_refund가 환불을 받는 주문 상태(그 밖은 not_refundable). */
const REFUNDABLE_ORDER_STATUSES: readonly string[] = ["paid", "partial_canceled", "duplicate"];

export interface AdminRefundInput {
  orderId: string;
  amount?: number | undefined;
  reason: string;
  /** none: 구독을 바꾸지 않는다(중복 결제 수동 환불). */
  entitlementAction: "revoke_now" | "keep_until_period_end" | "none";
  idempotencyKey: string;
}

export type SystemRefundOutcome = "done" | "unknown" | "failed" | "skipped";

export interface RefundService {
  adminRefund(admin: AuthenticatedUser, input: AdminRefundInput): Promise<AdminRefundResponse>;
  /** 중복 승인 주문 자동 전액 취소(DQ-11). 대사가 부른다. */
  refundDuplicate(order: OrderDetail): Promise<SystemRefundOutcome>;
  /** 미확정 환불 1건을 같은 키로 다시 보내 확정한다(재전송 시각 전이면 skipped). 대사가 부른다. */
  resolveOpen(refund: OpenRefund): Promise<SystemRefundOutcome>;
  /**
   * 사용자 즉시 중도해지가 방금 만든 환불 요청(requested) 1건을 토스에 바로 보낸다(정책 2026-12 §9). 권한 종료·금액 확정은 이미 RPC가 했다.
   * 결과를 모르면 unknown(대사가 같은 키로 재전송), 확정 거절이면 failed + `user_refund_failed` 알림. 던지지 않는다.
   * 결제 설정이 닫혀 있으면 skipped(행은 requested로 남아 설정이 열린 뒤 대사가 보낸다).
   */
  executeUserRefund(refund: UserRefundJob): Promise<SystemRefundOutcome>;
}

export interface UserRefundJob {
  refundId: string;
  orderUuid: string;
  amount: number;
  idempotencyKey: string;
  reason: string;
  createdAt: Date;
}

export interface RefundServiceDeps {
  ops: BillingOpsRepository;
  tossFactory: TossClientFactory;
  config: CheckoutConfigResult;
  clock?: () => Date;
}

interface RefundJob {
  refundId: string;
  /** 운영 알림용 주문 번호(pq_…). */
  orderId: string;
  amount: number;
  idempotencyKey: string;
  reason: string;
  createdAt: Date;
  /** 중복 승인 자동 취소(system:duplicate). 실패 알림은 호출 측의 duplicate_refund_failed 1건으로 합친다(3-2a §5). */
  duplicate: boolean;
  /** 지금까지의 재전송 횟수(백오프 계산). 관리자 같은 키 재호출은 모르므로 0(첫 백오프 10분). */
  resendCount: number;
}

/**
 * failed의 `transitioned`: 이 호출이 실제로 failed로 바꿨는지(applyRefund applied===true). 동시에 같은 환불을 정리한
 * 다른 호출(관리자 같은 키 재호출 ↔ tick)은 false라 알림을 다시 보내지 않는다(3-2a §5).
 */
type RefundResolution = { status: "done" | "unknown"; applied: ApplyRefundResult } | { status: "failed"; code: string; transitioned: boolean };

/** 취소 요청 오류의 분류(§1.1). 토스 오류가 아니면(DB 등) null — 호출 측이 그대로 던진다. */
type CancelErrorClass =
  | { kind: "pending"; code: string | null; httpStatus: number | null }
  | { kind: "server"; code: string; httpStatus: number }
  | { kind: "rejected"; code: string; httpStatus: number };

function classifyCancelError(error: unknown): CancelErrorClass | null {
  if (error instanceof TossNetworkError) return { kind: "pending", code: null, httpStatus: null };
  if (!(error instanceof TossApiError)) return null;
  if (error.status === 409 || error.status === 429 || TOSS_MAYBE_PROCESSED_CODES.has(error.code)) return { kind: "pending", code: error.code, httpStatus: error.status };
  if (error.status >= 500) return { kind: "server", code: error.code, httpStatus: error.status };
  if (error.status >= 400) return { kind: "rejected", code: error.code, httpStatus: error.status };
  return { kind: "pending", code: error.code, httpStatus: error.status };
}

export function nextResendDelayMs(resendCount: number): number {
  const index = Math.min(Math.max(resendCount - 1, 0), REFUND_RESEND_BACKOFF_MS.length - 1);
  return REFUND_RESEND_BACKOFF_MS[index] ?? REFUND_RESEND_BACKOFF_MS[REFUND_RESEND_BACKOFF_MS.length - 1] ?? 0;
}

/** 성공한 취소(cancelStatus DONE, 없으면 DONE으로 간주)만 더한다(3-2a T6). */
function canceledTotal(payment: TossPayment): number {
  return sumDoneCancels(payment.cancels);
}

/** 마지막 성공 취소(cancelStatus DONE, 없으면 DONE으로 간주)의 transactionKey(3-2a T6). */
function lastTransactionKey(payment: TossPayment): string | null {
  const done = (payment.cancels ?? []).filter((cancel) => cancel.cancelStatus === null || cancel.cancelStatus === "DONE");
  return done.at(-1)?.transactionKey ?? null;
}

export function createRefundService({ ops, tossFactory, config, clock = () => new Date() }: RefundServiceDeps): RefundService {
  function requireToss(): TossClient {
    if (!config.ok) throw new AppError("billing_unavailable", "결제 설정이 없어 환불할 수 없어요.", 403);
    return tossFactory(config.config);
  }

  async function markDone(job: RefundJob, payment: TossPayment): Promise<RefundResolution> {
    const applied = await ops.applyRefund({
      refundId: job.refundId,
      status: "done",
      transactionKey: lastTransactionKey(payment),
      errorCode: null,
      rawResponse: sanitizeTossPayment(payment),
    });
    if (applied.applied && applied.entitlementDowngraded) {
      // 3-3 D5 적용 단계 가드(QA M1): 환불은 토스에서 끝났고 주문·환불 기록은 반영됐지만, 그 사이 갱신돼 주문이 지난 기간이라 구독은 유지했다.
      billingAlert("refund_revoke_downgraded", {
        orderId: job.orderId,
        code: REVOKE_DOWNGRADED_CODE,
        detail: "revoke_now 환불 반영 시점에 주문이 지난 기간 — 구독 유지(none으로 낮춤). 현재 기간 처리는 관리자 판단(런북)",
      });
    }
    return { status: "done", applied };
  }

  async function markUnknown(job: RefundJob): Promise<RefundResolution> {
    return { status: "unknown", applied: await ops.applyRefund({ refundId: job.refundId, status: "unknown", transactionKey: null, errorCode: null, rawResponse: null }) };
  }

  /** failed로 바꾼다. 다른 호출이 먼저 done으로 정리했으면 그 결과를 따른다. */
  async function markFailed(job: RefundJob, code: string, raw: unknown): Promise<RefundResolution> {
    const marked = await ops.applyRefund({ refundId: job.refundId, status: "failed", transactionKey: null, errorCode: code, rawResponse: raw });
    if (!marked.applied && marked.status === "done") return { status: "done", applied: marked };
    return { status: "failed", code, transitioned: marked.applied };
  }

  /** 토스 주문 조회: 이번 환불 금액까지 취소가 반영됐는지. 조회 실패는 null(판단 보류). */
  async function lookupCovered(toss: TossClient, order: OrderDetail, job: RefundJob): Promise<{ covered: boolean; payment: TossPayment } | null> {
    try {
      const payment = await toss.getPaymentByOrderId(order.orderId);
      return { covered: canceledTotal(payment) >= order.canceledAmount + job.amount, payment };
    } catch (error) {
      console.error(`[refund] 환불 확인 조회 실패(order ${order.orderId})`, error instanceof Error ? error.message : "unknown");
      return null;
    }
  }

  /** paymentKey: 주문에 없으면(2단계 주문) 조회로 얻는다. */
  async function paymentKeyOf(toss: TossClient, order: OrderDetail): Promise<string | null> {
    return order.paymentKey ?? (await toss.getPaymentByOrderId(order.orderId)).paymentKey;
  }

  /** 4xx 확정 거절: 조회해서 이미 취소됐으면 done, 조회 실패면 unknown, 아니면 failed(거절 코드). */
  async function settleRejected(toss: TossClient, order: OrderDetail, job: RefundJob, code: string, httpStatus: number): Promise<RefundResolution> {
    const looked = await lookupCovered(toss, order, job);
    if (looked?.covered) return markDone(job, looked.payment);
    if (!looked) return markUnknown(job);
    return markFailed(job, code, { code, status: httpStatus });
  }

  /** 새로 만든 환불 요청을 토스에 처음 보낸다. 결과를 모르면 unknown(조회 1회) — 이후는 재전송이 정리한다. */
  async function execute(toss: TossClient, order: OrderDetail, job: RefundJob): Promise<RefundResolution> {
    const state: { tossCalled: boolean; definitiveFailure: string | null } = { tossCalled: false, definitiveFailure: null };
    try {
      const paymentKey = await paymentKeyOf(toss, order);
      if (!paymentKey) {
        state.definitiveFailure = "NO_PAYMENT_KEY";
        const marked = await ops.applyRefund({ refundId: job.refundId, status: "failed", transactionKey: null, errorCode: "NO_PAYMENT_KEY", rawResponse: null });
        return { status: "failed", code: "NO_PAYMENT_KEY", transitioned: marked.applied };
      }
      let payment: TossPayment;
      try {
        state.tossCalled = true;
        payment = await toss.cancelPayment(paymentKey, { cancelReason: job.reason, cancelAmount: job.amount, idempotencyKey: job.idempotencyKey });
      } catch (error) {
        const kind = classifyCancelError(error);
        if (!kind) throw error;
        if (kind.kind === "rejected") {
          // 거절이어도 먼저 조회한다(이미 취소된 결제 등). 반영돼 있으면 done, 아니면 실패 확정.
          const looked = await lookupCovered(toss, order, job);
          if (looked?.covered) return await markDone(job, looked.payment);
          if (!looked) return await markUnknown(job);
          // failed 기록이 실패해도 잠금 해제(catch)가 같은 코드로 failed를 다시 시도한다(unknown으로 남지 않게).
          state.definitiveFailure = kind.code;
          return await markFailed(job, kind.code, { code: kind.code, status: kind.httpStatus });
        }
        console.warn(`[refund] 취소 응답을 확인하지 못해 주문을 조회합니다(order ${order.orderId})`);
        await ops.applyRefund({ refundId: job.refundId, status: "unknown", transactionKey: null, errorCode: null, rawResponse: null });
        const looked = await lookupCovered(toss, order, job);
        if (looked?.covered) return await markDone(job, looked.payment);
        return await markUnknown(job);
      }
      return await markDone(job, payment);
    } catch (error) {
      // 잠금 해제(R4): 실패가 확정됐으면 failed, 토스 호출 전이면 failed, 호출 뒤면 unknown(같은 키 재전송이 정리한다).
      try {
        if (state.definitiveFailure) {
          await ops.applyRefund({ refundId: job.refundId, status: "failed", transactionKey: null, errorCode: state.definitiveFailure, rawResponse: null });
        } else {
          await ops.applyRefund({
            refundId: job.refundId,
            status: state.tossCalled ? "unknown" : "failed",
            transactionKey: null,
            errorCode: state.tossCalled ? null : "INTERNAL_ERROR",
            rawResponse: null,
          });
        }
      } catch (releaseError) {
        // 그래도 남은 requested·unknown은 대사가 같은 키 재전송으로 정리한다.
        console.error(`[refund] 환불 잠금 해제 실패 — 대사가 정리합니다(order ${order.orderId})`, releaseError instanceof Error ? releaseError.message : "unknown");
      }
      throw error;
    }
  }

  /** 기한(14일) 해제: 마지막으로 조회해 반영돼 있으면 done, 아니면 failed(UNRESOLVED_EXPIRED) + 알림 1회. 다시 보내지 않는다. */
  async function expire(toss: TossClient, order: OrderDetail, job: RefundJob): Promise<RefundResolution> {
    const looked = await lookupCovered(toss, order, job);
    if (looked?.covered) return markDone(job, looked.payment);
    // 조회 실패(응답 없음·빈 본문 등)는 "취소 없음"이 아니다 — unknown으로 두고 다음 tick이 조회만 다시 한다(재전송 없음).
    if (!looked) return markUnknown(job);
    const resolution = await markFailed(job, UNRESOLVED_EXPIRED_CODE, null);
    if (resolution.status === "failed" && resolution.transitioned && !job.duplicate) {
      billingAlert("refund_unresolved_expired", { orderId: order.orderId, code: UNRESOLVED_EXPIRED_CODE, detail: "미확정 환불 14일 — 재전송 중지, 토스 취소 없음(일일 대조가 늦은 반영을 맞춘다)" });
    }
    return resolution;
  }

  /** 결과를 받지 못한 재전송: 기록 + 백오프 뒤 다음 재전송. 같은 5xx가 3회면 조회 판정. */
  async function noteAndWait(toss: TossClient, order: OrderDetail, job: RefundJob, kind: Exclude<CancelErrorClass, { kind: "rejected" }>): Promise<RefundResolution> {
    const nextCheckAt = new Date(clock().getTime() + nextResendDelayMs(job.resendCount + 1));
    const noted = await ops.noteRefundResend({ refundId: job.refundId, code: kind.code, httpStatus: kind.httpStatus, nextCheckAt });
    if (kind.kind === "server" && noted.sameErrorCount >= REFUND_SAME_SERVER_ERROR_LIMIT) {
      const looked = await lookupCovered(toss, order, job);
      if (looked?.covered) return markDone(job, looked.payment);
      if (looked) {
        const resolution = await markFailed(job, REPLAY_SERVER_ERROR_CODE, { code: kind.code, status: kind.httpStatus });
        if (resolution.status === "failed" && resolution.transitioned && !job.duplicate) {
          billingAlert("refund_replay_stuck", { orderId: order.orderId, code: kind.code, detail: `같은 키 재전송 ${noted.sameErrorCount}회 연속 ${kind.httpStatus} — 토스 취소 없음, 런북(새 키) 확인` });
        }
        return resolution;
      }
    }
    return markUnknown(job);
  }

  /** 미확정 환불을 같은 Idempotency-Key·같은 body로 다시 보낸다(§1.1). */
  async function resend(toss: TossClient, order: OrderDetail, job: RefundJob): Promise<RefundResolution> {
    if (clock().getTime() - job.createdAt.getTime() >= REFUND_RESEND_DEADLINE_MS) return expire(toss, order, job);
    let paymentKey: string | null;
    try {
      paymentKey = await paymentKeyOf(toss, order);
    } catch (error) {
      const kind = classifyCancelError(error);
      if (!kind || kind.kind === "rejected") throw error;
      return markUnknown(job);
    }
    if (!paymentKey) return markFailed(job, "NO_PAYMENT_KEY", null);
    try {
      return markDone(job, await toss.cancelPayment(paymentKey, { cancelReason: job.reason, cancelAmount: job.amount, idempotencyKey: job.idempotencyKey }));
    } catch (error) {
      const kind = classifyCancelError(error);
      if (!kind) throw error;
      if (kind.kind === "rejected") return settleRejected(toss, order, job, kind.code, kind.httpStatus);
      console.warn(`[refund] 같은 키 재전송 결과 미확정(order ${order.orderId}, ${kind.code ?? "network"}) — 백오프 뒤 다시 보냅니다`);
      return noteAndWait(toss, order, job, kind);
    }
  }

  async function startOrResume(
    toss: TossClient,
    order: OrderDetail,
    input: { amount: number | null; reason: string; requestedBy: string; action: RefundEntitlementAction; idempotencyKey: string },
    /** 미확정 기존 환불을 이 호출에서 다시 보낼지(관리자 같은 키 재호출 = true). 중복 자동 취소는 tick의 resolveOpen이 보낸다(같은 tick 이중 재전송 방지). */
    resumeOpen = true,
  ): Promise<(RefundResolution & { refundId: string }) | { status: "rejected"; error: AppError }> {
    const requested = await ops.requestRefund({ orderUuid: order.id, ...input });
    switch (requested.outcome) {
      case "not_found":
        return { status: "rejected", error: new AppError("order_not_found", "주문을 찾지 못했어요.", 404) };
      case "exceeds":
        return { status: "rejected", error: new AppError("refund_exceeds_amount", "환불 금액이 남은 결제 금액보다 커요.", 409) };
      case "in_progress":
        return { status: "rejected", error: new AppError("refund_in_progress", "이 주문의 환불이 진행 중이에요.", 409) };
      case "not_refundable":
        return { status: "rejected", error: new AppError("conflict", "환불할 수 없는 주문이에요.", 409) };
      case "past_period":
        return { status: "rejected", error: new AppError("conflict", REVOKE_PAST_PERIOD_MESSAGE, 409, { reason: "revoke_past_period" }) };
      case "created":
      case "existing":
        break;
    }
    if (!requested.refundId || requested.amount === null) throw new Error("[refund] 환불 요청 응답이 올바르지 않습니다.");
    if (requested.outcome === "existing" && requested.orderUuid !== order.id) {
      return { status: "rejected", error: new AppError("conflict", "같은 멱등 키가 다른 주문에 쓰였어요.", 409) };
    }
    const job: RefundJob = {
      refundId: requested.refundId,
      orderId: order.orderId,
      amount: requested.amount,
      idempotencyKey: input.idempotencyKey,
      reason: input.reason,
      createdAt: requested.createdAt ?? clock(),
      duplicate: input.requestedBy === "system:duplicate",
      resendCount: 0,
    };
    let resolution: RefundResolution;
    if (requested.outcome === "created") {
      resolution = await execute(toss, order, job);
    } else if (requested.status === "done") {
      // 이미 끝난 환불(같은 키 재요청) — 토스를 다시 부르지 않고 현재 상태만 돌려준다.
      resolution = { status: "done", applied: await ops.applyRefund({ refundId: job.refundId, status: "done", transactionKey: null, errorCode: null, rawResponse: null }) };
    } else if (requested.status === "failed") {
      return { status: "rejected", error: new AppError("conflict", "이 멱등 키의 환불은 실패했어요. 새 키로 다시 요청해 주세요.", 409) };
    } else {
      // requested·unknown(앞 요청이 응답을 못 받았거나 도중에 죽음) → 같은 키로 **저장된** amount·reason을 다시 보낸다(§1.1).
      if (!resumeOpen) return { status: "unknown", applied: { applied: false, status: requested.status, orderStatus: order.status, canceledAmount: order.canceledAmount, subscriptionStatus: null, entitlementDowngraded: false }, refundId: job.refundId };
      const stored = await ops.getOpenRefund(job.refundId);
      resolution = stored
        ? await resend(toss, order, { ...job, amount: stored.amount, reason: stored.reason, createdAt: stored.createdAt, resendCount: stored.resendCount })
        : await resend(toss, order, job);
    }
    return { ...resolution, refundId: job.refundId };
  }

  async function markDuplicateFailed(order: OrderDetail, code: string): Promise<void> {
    // 같은 실패를 매 tick 다시 알리지 않도록 자동 취소 대상에서 뺀다(QA LOW-4). 이후는 관리자 수동 환불로 처리한다.
    billingAlert("duplicate_refund_failed", { orderId: order.orderId, code, detail: "자동 전액 취소 실패 — 관리자 수동 환불 필요(재시도·재알림 없음)" });
    try {
      await ops.setOrderAttention(order.id, DUPLICATE_REFUND_FAILED_ATTENTION);
    } catch (error) {
      console.error(`[refund] 중복 주문 표시 실패(order ${order.orderId})`, error instanceof Error ? error.message : "unknown");
    }
  }

  return {
    async adminRefund(admin, input) {
      const toss = requireToss();
      const order = await ops.getOrderByOrderId(input.orderId);
      if (!order) throw new AppError("order_not_found", "주문을 찾지 못했어요.", 404);
      if (input.entitlementAction === "revoke_now") {
        // 3-3 D5: 지난 기간 주문 + revoke_now 거부. 마이그레이션 3-3 전에도 막히도록 서버가 RPC보다 먼저 본다.
        // 판정 순서는 RPC와 같다: 같은 키 기존 환불(existing — 같은 키 재호출은 저장된 환불을 이어 간다)과
        // 환불 불가 상태(not_refundable)는 RPC가 먼저 답하므로 여기서 막지 않는다.
        const existing = await ops.findRefundByIdempotencyKey(input.idempotencyKey);
        if (!existing && REFUNDABLE_ORDER_STATUSES.includes(order.status)) {
          const sub = await ops.getSubscription(order.subscriptionId);
          if (sub && isRevokePastPeriod(order, sub)) throw new AppError("conflict", REVOKE_PAST_PERIOD_MESSAGE, 409, { reason: "revoke_past_period" });
        }
      }
      const result = await startOrResume(toss, order, {
        amount: input.amount ?? null,
        reason: input.reason,
        requestedBy: `admin:${admin.id}`,
        action: input.entitlementAction,
        idempotencyKey: input.idempotencyKey,
      });
      console.info(
        `[billing-admin] ${JSON.stringify({ admin: maskForLog(admin.id), orderId: order.orderId, amount: input.amount ?? "remaining", action: input.entitlementAction, result: result.status })}`,
      );
      if (result.status === "rejected") throw result.error;
      if (result.status === "failed") {
        throw new AppError("billing_provider_error", "토스페이먼츠 취소가 완료되지 않았어요.", 502, { code: result.code });
      }
      return {
        refundId: result.refundId,
        status: result.status,
        canceledAmount: result.applied.canceledAmount,
        orderStatus: result.applied.orderStatus ?? order.status,
        subscriptionStatus: result.applied.subscriptionStatus,
      };
    },

    async refundDuplicate(order) {
      if (!config.ok) return "skipped";
      const toss = tossFactory(config.config);
      const result = await startOrResume(toss, order, {
        amount: null,
        reason: "중복 결제 자동 취소",
        requestedBy: "system:duplicate",
        action: "none",
        idempotencyKey: `dup_${order.orderId}`,
      }, false);
      if (result.status === "rejected") {
        if (result.error.code === "refund_in_progress") {
          // 다른(관리자) 환불이 진행 중이다 — 조용히 넘기지 않고 알린다. 그 환불은 대사의 미확정 환불 정리가 끝낸다.
          billingAlert("duplicate_refund_pending", { orderId: order.orderId, code: result.error.code });
          return "unknown";
        }
        await markDuplicateFailed(order, result.error.code);
        return "failed";
      }
      if (result.status === "failed") {
        // 이 호출이 failed로 바꾼 경우에만 알린다(동시 정리 중복 알림 방지).
        if (result.transitioned) await markDuplicateFailed(order, result.code);
        return "failed";
      }
      if (result.status === "done") billingAlert("duplicate_paid", { orderId: order.orderId, detail: "자동 전액 취소 완료" });
      return result.status;
    },

    async executeUserRefund(refund) {
      const order = await ops.getOrderDetail(refund.orderUuid).catch((error: unknown) => {
        console.error("[refund] 즉시 해지 환불 주문 조회 실패 — 대사가 같은 키로 보냅니다", error instanceof Error ? error.message : "unknown");
        return null;
      });
      if (!order) return "unknown";
      if (!config.ok) {
        billingAlert("user_refund_failed", { orderId: order.orderId, code: "BILLING_CONFIG_CLOSED", detail: "결제 설정이 닫혀 즉시 해지 환불을 보내지 못함 — 설정이 열리면 대사가 같은 키로 보낸다" });
        return "skipped";
      }
      const toss = tossFactory(config.config);
      let resolution: RefundResolution;
      try {
        resolution = await execute(toss, order, {
          refundId: refund.refundId,
          orderId: order.orderId,
          amount: refund.amount,
          idempotencyKey: refund.idempotencyKey,
          reason: refund.reason,
          createdAt: refund.createdAt,
          duplicate: false,
          resendCount: 0,
        });
      } catch (error) {
        // execute가 행을 unknown(토스 호출 뒤)·failed(호출 전)로 풀어 두었다 — 대사·운영 알림이 이어 받는다.
        console.error(`[refund] 즉시 해지 환불 실행 중 오류(order ${order.orderId})`, error instanceof Error ? error.message : "unknown");
        billingAlert("user_refund_failed", { orderId: order.orderId, code: "INTERNAL_ERROR", detail: "즉시 해지 환불 실행 중 서버 오류 — 환불 행 상태 확인(unknown이면 대사가 재전송)" });
        return "unknown";
      }
      if (resolution.status === "failed" && resolution.transitioned) {
        billingAlert("user_refund_failed", {
          orderId: order.orderId,
          code: resolution.code,
          detail: "즉시 중도해지 환불 토스 취소 거절 — 권한은 이미 종료, 금액은 확정. 런북: 관리자 환불(같은 금액, entitlementAction none, 새 키)",
        });
      }
      return resolution.status;
    },

    async resolveOpen(refund) {
      if (!config.ok) return "skipped";
      const toss = tossFactory(config.config);
      const order = await ops.getOrderDetail(refund.orderUuid);
      if (!order) return "skipped";
      // 재전송 시각(next_check_at, 백오프) 전이면 건드리지 않는다.
      if (refund.nextCheckAt && refund.nextCheckAt.getTime() > clock().getTime()) return "skipped";
      const resolution = await resend(toss, order, {
        refundId: refund.id,
        orderId: order.orderId,
        amount: refund.amount,
        idempotencyKey: refund.idempotencyKey,
        reason: refund.reason,
        createdAt: refund.createdAt,
        duplicate: refund.requestedBy === "system:duplicate",
        resendCount: refund.resendCount,
      });
      // 중복 자동 취소의 실패(기한·재전송 고착·거절)는 duplicate_refund_failed 1건만 보낸다(3-2a §5).
      if (resolution.status === "failed" && resolution.transitioned && refund.requestedBy === "system:duplicate") await markDuplicateFailed(order, resolution.code);
      return resolution.status;
    },
  };
}
