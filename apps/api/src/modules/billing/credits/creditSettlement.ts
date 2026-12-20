import type { CreditOrderRecord, CreditOrderRepository } from "../../../infrastructure/persistence/creditOrderRepository";
import { isTossPaymentNotFound, sumDoneCancels, type TossPayment } from "../../../infrastructure/payments/toss/tossClient";
import type { TossPaymentClient } from "../../../infrastructure/payments/toss/tossPaymentClient";
import { billingAlert } from "../opsAlert";
import { autoRemainderIdempotencyKey, type CreditAutoRemainder } from "./creditAutoRemainder";

/**
 * 충전 주문 결과 반영(C2). confirm·tick·웹훅·일일 대조가 같은 경로를 쓴다 — 지급은 RPC `credit_order_apply_paid` 한 번(멱등)뿐이다.
 *
 * - **지급은 토스 status가 `DONE`일 때만**(orderId·금액이 주문과 같을 때). 지급 전인 주문이 토스에서 이미 `CANCELED`·`PARTIAL_CANCELED`면
 *   돈이 (일부) 돌아간 결제이므로 지급하지 않고 주문을 `failed`(`TOSS_CANCELED_BEFORE_GRANT`)로 닫은 뒤 critical 알림
 *   `credit_canceled_before_grant`(코드 리뷰 HIGH, 2026-12-20 오너 결정 — 취소된 결제에는 크레딧을 주지 않는다). 부분 취소(`PARTIAL_CANCELED`)면
 *   남은 금액을 자동 취소한다(2026-12-20 오너 결정, `creditAutoRemainder.ts`).
 * - 금액이 다르면 지급하지 않고 `amount_mismatch` 알림 — 주문은 그대로 둔다(운영 확인).
 * - ABORTED·EXPIRED는 실패 확정. READY·IN_PROGRESS·WAITING_FOR_DEPOSIT 등은 미확정 — 승인 시작(없으면 생성) 뒤
 *   `CREDIT_NONTERMINAL_CUTOFF_MS`(24시간, 2026-12-20 오너 결정)가 지나도 그대로면 `failed`(`TOSS_NONTERMINAL_TIMEOUT`) + 알림 `credit_order_stuck`.
 * - 조회 404(NOT_FOUND_PAYMENT): 승인 호출이 토스에 닿지 않았다. 승인 시작 뒤 30분이 지나면 실패로 확정한다(토스 승인 유효 시간 10분 — Q42 확인 필요).
 * - 주문의 키 모드(`toss_mode`)가 지금 일반결제 키 모드와 다르면(테스트 → 라이브 전환 뒤 남은 주문) 토스를 부르지 않는다 — 다른 MID·키로는
 *   그 결제를 조회·취소할 수 없다. 열린 주문(pending·confirming·unknown)은 조회 때 `failed`(`TOSS_MODE_CHANGED`)로 닫고 알림 1회
 *   (pending은 warn `credit_mode_mismatch`, 승인 호출 뒤인 confirming·unknown은 critical `credit_order_stuck`). 지급된 주문은 알림만.
 * - 토스 쪽 취소 금액이 우리 기록보다 크면: 우리 미확정 환불이 그 금액이면 확정, 아니면 상점관리자 직접 취소로 보고 `credit_external_cancel`
 *   알림만 낸다(자동 회수 없음 — 관리자가 처리, 계획 §7).
 */

export const CREDIT_LOOKUP_NOT_FOUND_GRACE_MS = 30 * 60 * 1000;
/** confirming이 이 시간 동안 바뀌지 않으면 처리하던 요청이 죽은 것으로 보고 조회로만 정리한다(Basic STALE_CONFIRMING_MS와 같다). */
export const CREDIT_STALE_CONFIRMING_MS = 2 * 60 * 1000;
/** 토스 status가 READY·IN_PROGRESS 등 미확정으로 남아도 이 시간이 지나면 실패로 닫는다(24시간 — 2026-12-20 오너 결정). */
export const CREDIT_NONTERMINAL_CUTOFF_MS = 24 * 60 * 60 * 1000;
/** 토스에서 승인된 적이 있는 상태(돈을 받았다가 취소된 것 포함). 지급된 주문과 토스를 비교할 때 쓴다. */
export const TOSS_CAPTURED_STATUSES: ReadonlySet<string> = new Set(["DONE", "CANCELED", "PARTIAL_CANCELED"]);
const TOSS_CANCELED_STATUSES: ReadonlySet<string> = new Set(["CANCELED", "PARTIAL_CANCELED"]);
const TOSS_FAILED: ReadonlySet<string> = new Set(["ABORTED", "EXPIRED"]);
const PAID_LIKE: ReadonlySet<string> = new Set(["paid", "partial_canceled", "canceled"]);

export const CREDIT_PAYMENT_FAILED_MESSAGE = "결제가 완료되지 않았어요. 다시 시도해 주세요.";

export type CreditSettleResult =
  | { type: "paid"; order: CreditOrderRecord }
  | { type: "failed"; order: CreditOrderRecord; failure: { code: string; message: string } }
  | { type: "unresolved"; order: CreditOrderRecord };

/** 지급된 적이 있는 주문(paid·partial_canceled·canceled). */
export function isPaidLike(order: Pick<CreditOrderRecord, "status">): boolean {
  return PAID_LIKE.has(order.status);
}

/** 토스에서 승인된 적이 있는 결제(DONE·CANCELED·PARTIAL_CANCELED) — 지급 판단에는 쓰지 않는다(지급은 DONE만). */
export function isTossCaptured(payment: Pick<TossPayment, "status">): boolean {
  return payment.status !== null && TOSS_CAPTURED_STATUSES.has(payment.status);
}

function rawSummary(payment: TossPayment): Record<string, unknown> {
  // 민감정보 없이 판정에 쓴 값만 남긴다(카드번호·영수증 URL 제외).
  return { status: payment.status, totalAmount: payment.totalAmount, approvedAt: payment.approvedAt, method: payment.method };
}

export interface CreditSettlement {
  /** 지금 일반결제 키 모드(없으면 null — 조회하지 않는다). */
  readonly mode: "test" | "live" | null;
  /** 주문 모드가 지금 키 모드와 같은지. 다르면(alert가 false가 아니면) 알림을 내고 false. */
  modeMatches(order: CreditOrderRecord, step: string, alert?: boolean): boolean;
  /**
   * 토스 Payment 한 건으로 주문을 정리한다. toss가 있으면 지급 전 일부 취소 결제의 남은 금액 자동 취소도 바로 보낸다
   * (없으면 기록만 — tick이 보낸다).
   */
  applyPayment(order: CreditOrderRecord, payment: TossPayment, toss?: TossPaymentClient | null): Promise<CreditSettleResult>;
  /** orderId로 조회해 정리한다(다시 승인하지 않는다). 모드가 다르면 조회하지 않는다. */
  lookup(toss: TossPaymentClient, order: CreditOrderRecord): Promise<CreditSettleResult>;
  /** 토스 취소 금액과 우리 환불 기록을 맞춘다(웹훅·일일 대조). 맞췄거나 할 일이 없으면 true, 불일치(알림)면 false. */
  syncCancels(order: CreditOrderRecord, payment: TossPayment): Promise<boolean>;
}

export interface CreditSettlementDeps {
  orders: CreditOrderRepository;
  clock: () => Date;
  /** 지금 일반결제 키 모드. 기본 null(키 없음). */
  mode?: "test" | "live" | null;
  /** 지급 전 일부 취소 결제의 남은 금액 자동 취소(2026-12-20 오너 결정). 없으면 알림만. */
  autoRemainder?: CreditAutoRemainder;
}

export function createCreditSettlement({ orders, clock, mode = null, autoRemainder }: CreditSettlementDeps): CreditSettlement {
  async function fail(order: CreditOrderRecord, code: string, message: string): Promise<CreditSettleResult> {
    const marked = await orders.markFailed(order.orderId, code, message, ["pending", "confirming", "unknown"]);
    if (marked.outcome === "not_found") return { type: "unresolved", order };
    if (isPaidLike(marked.order)) return { type: "paid", order: marked.order };
    if (marked.order.status === "failed" || marked.order.status === "expired") {
      return {
        type: "failed",
        order: marked.order,
        failure: { code: marked.order.failureCode ?? code, message: marked.order.failureMessage ?? message },
      };
    }
    return { type: "unresolved", order: marked.order };
  }

  function modeMatches(order: CreditOrderRecord, step: string, alert = true): boolean {
    if (mode !== null && order.tossMode === mode) return true;
    if (!alert) return false;
    billingAlert("credit_mode_mismatch", {
      orderId: order.orderId,
      code: `${order.tossMode}->${mode ?? "none"}`,
      step,
      detail: "충전 주문의 키 모드가 지금 일반결제 키와 다름 — 조회·취소하지 않음, 이전 키의 상점관리자에서 확인",
    });
    return false;
  }

  /**
   * 지급 전 주문이 토스에서 CANCELED·PARTIAL_CANCELED — 모든 감지 경로(confirm·tick·웹훅·일일 대조)가 여기로 온다. 크레딧은 주지 않는다.
   * 처음 감지면 failed(`TOSS_CANCELED_BEFORE_GRANT`) + critical 알림. 남은 금액이 있으면(PARTIAL_CANCELED) 자동 취소(2026-12-20 오너 결정),
   * 이미 닫힌 주문이면 알림 없이 자동 취소 기록만 이어 본다(우리 취소가 반영되면 웹훅이 다시 오므로).
   */
  async function canceledBeforeGrant(order: CreditOrderRecord, payment: TossPayment, toss: TossPaymentClient | null): Promise<CreditSettleResult> {
    const partial = payment.status === "PARTIAL_CANCELED";
    const open = order.status === "pending" || order.status === "confirming" || order.status === "unknown";
    let result: CreditSettleResult;
    let firstDetection: boolean;
    if (open) {
      result = await fail(order, "TOSS_CANCELED_BEFORE_GRANT", CREDIT_PAYMENT_FAILED_MESSAGE);
      firstDetection = true;
    } else {
      // 이미 닫힌(failed·expired) 주문: 처음 보는 건 "부분 취소인데 자동 취소 기록이 아직 없음"뿐이다. 전액 취소된 닫힌 주문은
      // 돌려줄 것도 지급할 것도 없어 알리지 않는다 — 일일 대조가 같은 주문을 날마다 다시 알리지 않게(2026-12-20 리뷰).
      result = { type: "failed", order, failure: { code: order.failureCode ?? "TOSS_CANCELED_BEFORE_GRANT", message: order.failureMessage ?? CREDIT_PAYMENT_FAILED_MESSAGE } };
      firstDetection = partial && autoRemainder !== undefined && (await orders.getRefundByKey(autoRemainderIdempotencyKey(order.orderId))) === null;
    }
    if (firstDetection) {
      billingAlert("credit_canceled_before_grant", {
        orderId: order.orderId,
        code: payment.status ?? "unknown",
        detail: `지급 전 충전 주문이 토스에서 ${payment.status ?? "?"} — 크레딧 지급 안 함(취소 ${sumDoneCancels(payment.cancels)}원)${partial ? ", 남은 금액은 자동 취소" : ""}`,
      });
    }
    if (autoRemainder && result.type !== "paid") await autoRemainder.start(toss, result.order, payment);
    return result;
  }

  async function applyPayment(order: CreditOrderRecord, payment: TossPayment, toss: TossPaymentClient | null = null): Promise<CreditSettleResult> {
    if (payment.orderId !== null && payment.orderId !== order.orderId) {
      billingAlert("amount_mismatch", { orderId: order.orderId, code: "order_id_mismatch", detail: "토스 응답의 orderId가 충전 주문과 다름 — 지급하지 않음" });
      return { type: "unresolved", order };
    }
    if (payment.status !== null && TOSS_FAILED.has(payment.status)) {
      if (isPaidLike(order)) return { type: "paid", order };
      return fail(order, payment.failure?.code ?? payment.status, payment.failure?.message ?? CREDIT_PAYMENT_FAILED_MESSAGE);
    }
    if (payment.status !== null && TOSS_CANCELED_STATUSES.has(payment.status) && !isPaidLike(order)) return canceledBeforeGrant(order, payment, toss);
    if (payment.status !== "DONE") {
      if (isPaidLike(order)) return { type: "paid", order };
      const since = (order.confirmStartedAt ?? order.createdAt).getTime();
      if (clock().getTime() - since >= CREDIT_NONTERMINAL_CUTOFF_MS) {
        billingAlert("credit_order_stuck", {
          orderId: order.orderId,
          code: payment.status ?? "unknown",
          detail: "토스 상태가 24시간 넘게 미확정 — 실패로 닫음(토스에서 나중에 DONE이 되면 tick·대조가 지급)",
        });
        return fail(order, "TOSS_NONTERMINAL_TIMEOUT", CREDIT_PAYMENT_FAILED_MESSAGE);
      }
      return { type: "unresolved", order };
    }
    if (payment.totalAmount !== order.amount) {
      billingAlert("amount_mismatch", { orderId: order.orderId, code: "credit_amount", detail: "토스 승인 금액이 충전 주문 금액과 다름 — 지급하지 않음" });
      return { type: "unresolved", order };
    }
    const applied = await orders.applyPaid({
      orderId: order.orderId,
      paymentKey: payment.paymentKey,
      totalAmount: payment.totalAmount,
      approvedAt: payment.approvedAt ? new Date(payment.approvedAt) : null,
      raw: rawSummary(payment),
    });
    switch (applied.outcome) {
      case "paid":
        if (applied.previousStatus === "failed" || applied.previousStatus === "expired") {
          billingAlert("credit_paid_recovered", { orderId: order.orderId, code: applied.previousStatus, detail: "닫힌 충전 주문이 토스에서 승인돼 있어 크레딧을 지급함" });
        }
        return { type: "paid", order: applied.order };
      case "duplicate":
        return { type: "paid", order: applied.order };
      case "amount_mismatch":
        billingAlert("amount_mismatch", { orderId: order.orderId, code: "credit_amount" });
        return { type: "unresolved", order: applied.order };
      case "canceled_before_grant":
        // confirm이 DONE을 들고 있는 사이 웹훅·tick이 지급 전 취소로 닫았다 — 지급하지 않는다(늦은 DONE은 이 주문에 한 번뿐).
        billingAlert("credit_canceled_before_grant", {
          orderId: order.orderId,
          code: "late_done",
          detail: "지급 전 취소로 닫힌 충전 주문에 늦은 DONE 응답 — 크레딧 지급 안 함(남은 금액은 자동 취소 경로가 처리)",
        });
        return {
          type: "failed",
          order: applied.order,
          failure: { code: "TOSS_CANCELED_BEFORE_GRANT", message: applied.order.failureMessage ?? CREDIT_PAYMENT_FAILED_MESSAGE },
        };
      case "user_missing":
        billingAlert("paid_unapplied", { orderId: order.orderId, code: "user_missing", detail: "탈퇴 회원의 충전 주문이 승인됨 — 크레딧 지급 불가, 환불 처리 필요" });
        return { type: "unresolved", order: applied.order };
      case "not_found":
        return { type: "unresolved", order };
    }
  }

  return {
    mode,
    modeMatches,
    applyPayment,

    async lookup(toss, order) {
      if (!modeMatches(order, "lookup", false)) {
        // 열린 주문(pending·confirming·unknown)은 지금 키로 조회할 수 없으니 실패로 닫는다(알림 1회 — 닫힌 뒤에는 다시 보지 않는다).
        if (order.status === "pending") {
          billingAlert("credit_mode_mismatch", { orderId: order.orderId, code: `${order.tossMode}->${mode ?? "none"}`, step: "lookup", detail: "키 모드가 바뀐 결제 전 주문 — 실패로 닫음" });
        } else {
          // 승인 호출 뒤라 이전 키로 돈을 받았을 수 있다 — critical. 이전 키의 상점관리자에서 확인하고 필요하면 adjust·취소.
          billingAlert("credit_order_stuck", {
            orderId: order.orderId,
            code: "TOSS_MODE_CHANGED",
            step: "lookup",
            detail: `키 모드가 바뀌어(${order.tossMode}->${mode ?? "none"}) 승인 결과를 조회할 수 없는 주문 — 실패로 닫음, 이전 키 상점관리자에서 결제 여부 확인`,
          });
        }
        return fail(order, "TOSS_MODE_CHANGED", CREDIT_PAYMENT_FAILED_MESSAGE);
      }
      let payment: TossPayment;
      try {
        payment = await toss.getPaymentByOrderId(order.orderId);
      } catch (error) {
        if (!isTossPaymentNotFound(error)) return { type: "unresolved", order };
        const since = (order.status === "pending" ? order.createdAt : (order.confirmStartedAt ?? order.updatedAt)).getTime();
        if (clock().getTime() - since < CREDIT_LOOKUP_NOT_FOUND_GRACE_MS) return { type: "unresolved", order };
        if (order.status === "pending") {
          const expired = await orders.expirePending(order.orderId, new Date(clock().getTime() - CREDIT_LOOKUP_NOT_FOUND_GRACE_MS));
          return expired.outcome === "expired" ? { type: "failed", order: expired.order, failure: { code: "EXPIRED", message: CREDIT_PAYMENT_FAILED_MESSAGE } } : { type: "unresolved", order };
        }
        return fail(order, "NOT_FOUND_PAYMENT", CREDIT_PAYMENT_FAILED_MESSAGE);
      }
      return applyPayment(order, payment, toss);
    },

    async syncCancels(order, payment) {
      const tossCanceled = sumDoneCancels(payment.cancels);
      if (tossCanceled === order.refundedAmount) return true;
      if (tossCanceled < order.refundedAmount) {
        billingAlert("cancel_amount_mismatch", { orderId: order.orderId, code: "toss_less", detail: "충전 주문: 우리 환불 기록이 토스 취소 금액보다 큼" });
        return false;
      }
      const open = (await orders.listRefunds(order.id)).filter((r) => r.status === "requested" || r.status === "unknown");
      const matching = open.find((r) => order.refundedAmount + r.refundAmount <= tossCanceled);
      if (matching) {
        const applied = await orders.applyRefund(matching.id, "done", null);
        return applied.outcome !== "not_found";
      }
      if (open.length > 0) return true; // 우리 환불이 진행 중 — 늦게 반영될 수 있다(재전송·조회가 맞춘다).
      billingAlert("credit_external_cancel", {
        orderId: order.orderId,
        code: String(tossCanceled - order.refundedAmount),
        detail: "토스에서 직접 취소된 충전 주문(우리 환불 요청 없음) — 크레딧 회수·기록은 관리자가 처리",
      });
      return false;
    },
  };
}
