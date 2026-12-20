import type { CreditOrderRecord, CreditOrderRepository, CreditRefundRecord } from "../../../infrastructure/persistence/creditOrderRepository";
import { isTossCredentialError, sumDoneCancels, TossApiError, TossNetworkError, TOSS_MAYBE_PROCESSED_CODES, type TossPayment } from "../../../infrastructure/payments/toss/tossClient";
import type { TossPaymentClient } from "../../../infrastructure/payments/toss/tossPaymentClient";
import { billingAlert } from "../opsAlert";

/**
 * 지급 전 일부 취소된 충전 결제의 **남은 금액 자동 취소**(2026-12-20 오너 결정 — 크레딧 없이 돈만 일부 나간 상태를 남기지 않는다).
 *
 * - 대상: 크레딧을 지급하지 않은 주문이 토스에서 `PARTIAL_CANCELED`(settlement가 감지 — confirm·tick 조회·웹훅·일일 대조 같은 경로).
 *   크레딧은 어떤 경우에도 지급하지 않는다. 전부 `CANCELED`면 취소할 것이 없다(열린 기록이 있으면 done으로 닫는다).
 * - 기록: `credit_refunds` 한 행(kind `auto_remainder`, 키 `cra_{orderId}` — 주문당 1건, 수수료 0, 회수·원장 없음, 주문은 `failed` 유지).
 *   tick의 환불 재전송(`retryOpenRefunds`)이 이 행을 다시 보내므로 끝날 때까지 이어진다.
 * - 금액: 보낼 때마다 토스를 다시 조회해 `totalAmount − DONE 취소 합`으로 정한다(우리 숫자만 믿지 않는다). 0 이하면 할 일 없음(done).
 *   DONE이 아닌 취소가 있으면 보내지 않고 다음 tick으로 미룬다(알림). 한 번 보낸 뒤에는 금액을 고정한다(같은 Idempotency-Key·같은 본문).
 * - 결과: 성공 → done + warn `credit_auto_remainder_done`. 토스 4xx → 다시 조회해 전부 취소됐으면 done, 아니면 failed +
 *   critical `credit_auto_remainder_failed`(자동 재시도 중단, 관리자 처리). 네트워크·5xx·409·429 → unknown, 다음 tick에 같은 키로
 *   다시 보냄, 재전송이 `CREDIT_AUTO_REMAINDER_ALERT_AFTER`회째면 critical `credit_auto_remainder_failed`(code `retrying`). 14일 상한은
 *   일반 환불 재전송과 같다.
 * - 주문 키 모드가 지금 키와 다르면 보내지 않고 `credit_mode_mismatch`(warn)만.
 */

export const CREDIT_AUTO_REMAINDER_REASON = "결제 일부 취소로 남은 금액 자동 환불";
/** 재전송이 이 횟수에 이르면 critical 알림 1회(그 뒤에도 14일까지 같은 키로 계속 보낸다). */
export const CREDIT_AUTO_REMAINDER_ALERT_AFTER = 3;

export function autoRemainderIdempotencyKey(orderId: string): string {
  return `cra_${orderId}`;
}

/** 토스 결제의 남은 금액(= totalAmount − DONE 취소 합)과 끝나지 않은 취소가 있는지. */
export function tossRemainder(payment: Pick<TossPayment, "totalAmount" | "cancels">): { remainder: number; pendingCancel: boolean } {
  const cancels = payment.cancels ?? [];
  const pendingCancel = cancels.some((c) => c.cancelStatus !== null && c.cancelStatus !== "DONE");
  return { remainder: Math.max(0, (payment.totalAmount ?? 0) - sumDoneCancels(cancels)), pendingCancel };
}

export interface CreditAutoRemainder {
  /**
   * 감지: 지급 전 주문이 토스에서 (일부) 취소됨. 기록하고, toss가 있으면 바로 보낸다(없으면 tick이 보낸다).
   * 던지지 않는다(감지 경로 — confirm·웹훅·대조 — 를 깨지 않게 내부에서 알림·로그).
   */
  start(toss: TossPaymentClient | null, order: CreditOrderRecord, payment: TossPayment): Promise<void>;
  /** tick 재전송(열린 auto_remainder 행). 키 오류만 던진다(나머지 행도 같으므로 호출 측이 멈춘다). */
  retry(toss: TossPaymentClient, order: CreditOrderRecord, refund: CreditRefundRecord): Promise<CreditRefundRecord>;
}

export interface CreditAutoRemainderDeps {
  orders: CreditOrderRepository;
  /** 지금 일반결제 키 모드(없으면 null — 보내지 않는다). */
  mode: "test" | "live" | null;
}

export function createCreditAutoRemainder({ orders, mode }: CreditAutoRemainderDeps): CreditAutoRemainder {
  /** 같은 주문의 동시 전송은 프로세스 안에서 하나로 묶는다(여러 인스턴스는 토스 Idempotency-Key가 막는다). */
  const inflight = new Map<string, Promise<CreditRefundRecord>>();

  function modeMatches(order: CreditOrderRecord): boolean {
    if (mode !== null && order.tossMode === mode) return true;
    billingAlert("credit_mode_mismatch", { orderId: order.orderId, code: `${order.tossMode}->${mode ?? "none"}`, step: "credit_auto_remainder", detail: "남은 금액 자동 취소: 주문 키 모드가 지금 키와 다름 — 보내지 않음" });
    return false;
  }

  async function finish(refund: CreditRefundRecord, outcome: "done" | "failed" | "unknown" | "resent", code: string | null): Promise<CreditRefundRecord> {
    const applied = await orders.applyRefund(refund.id, outcome, code);
    return applied.outcome === "not_found" ? refund : applied.refund;
  }

  async function send(toss: TossPaymentClient, order: CreditOrderRecord, initial: CreditRefundRecord, resend: boolean): Promise<CreditRefundRecord> {
    let refund = initial;
    if (refund.status === "done" || refund.status === "failed") return refund;
    if (!modeMatches(order)) return refund;
    let payment: TossPayment;
    try {
      payment = await toss.getPaymentByOrderId(order.orderId);
    } catch (error) {
      if (error instanceof TossApiError && isTossCredentialError(error)) throw error;
      console.warn(`[creditAutoRemainder] 결제 재조회 실패(order ${order.orderId}) — 다음 tick에 다시 봄`);
      return refund;
    }
    const { remainder, pendingCancel } = tossRemainder(payment);
    if (pendingCancel) {
      billingAlert("credit_auto_remainder_pending", { orderId: order.orderId, detail: "끝나지 않은 토스 취소가 있어 남은 금액 자동 취소를 미룸 — 다음 tick에 다시 봄" });
      return refund;
    }
    if (remainder <= 0) {
      const done = await finish(refund, "done", null);
      billingAlert("credit_auto_remainder_done", { orderId: order.orderId, code: "0", detail: "토스에서 이미 전액 취소됨 — 남은 금액 없음" });
      return done;
    }
    if (refund.status === "requested") {
      // 아직 보내지 않았다 — 금액을 토스 최신 값으로 맞춘다(보낸 뒤에는 고정).
      const updated = await orders.requestAutoRemainder(order.orderId, remainder, CREDIT_AUTO_REMAINDER_REASON);
      if (updated.outcome !== "requested" && updated.outcome !== "existing") return refund;
      refund = updated.refund;
      if (refund.status === "done" || refund.status === "failed") return refund;
    } else if (refund.refundAmount !== remainder) {
      billingAlert("credit_auto_remainder_failed", {
        orderId: order.orderId,
        code: "amount_changed",
        detail: `보낸 뒤 토스 남은 금액이 바뀜(기록 ${refund.refundAmount}원, 토스 ${remainder}원) — 자동 취소 중단, 상점관리자에서 확인`,
      });
      return finish(refund, "failed", "amount_changed");
    }
    const paymentKey = payment.paymentKey;
    if (!paymentKey) return refund;
    try {
      await toss.cancelPayment(paymentKey, {
        cancelReason: CREDIT_AUTO_REMAINDER_REASON,
        cancelAmount: refund.refundAmount,
        idempotencyKey: autoRemainderIdempotencyKey(order.orderId),
      });
    } catch (error) {
      if (error instanceof TossApiError && isTossCredentialError(error)) throw error;
      const definitive =
        error instanceof TossApiError && error.status >= 400 && error.status < 500 && error.status !== 409 && error.status !== 429 && !TOSS_MAYBE_PROCESSED_CODES.has(error.code);
      if (definitive) {
        try {
          const again = tossRemainder(await toss.getPaymentByOrderId(order.orderId));
          if (!again.pendingCancel && again.remainder === 0) {
            const done = await finish(refund, "done", null);
            billingAlert("credit_auto_remainder_done", { orderId: order.orderId, code: String(refund.refundAmount), detail: `토스가 ${error.code}로 답했지만 재조회로 전액 취소 확인` });
            return done;
          }
        } catch {
          // 재조회 실패 — 아래에서 실패로 멈춘다(관리자 확인).
        }
        billingAlert("credit_auto_remainder_failed", { orderId: order.orderId, code: error.code, detail: "남은 금액 자동 취소를 토스가 거절 — 자동 재시도 중단, 상점관리자에서 처리" });
        return finish(refund, "failed", error.code);
      }
      const code = error instanceof TossApiError ? error.code : error instanceof TossNetworkError ? error.kind : "unknown";
      const next = await finish(refund, resend ? "resent" : "unknown", code);
      if (resend && next.resendCount === CREDIT_AUTO_REMAINDER_ALERT_AFTER) {
        billingAlert("credit_auto_remainder_failed", {
          orderId: order.orderId,
          code: "retrying",
          detail: `남은 금액 자동 취소가 ${CREDIT_AUTO_REMAINDER_ALERT_AFTER}회 재전송에도 미확정(${code}) — 같은 키로 계속 재시도, 상점관리자 확인`,
        });
      }
      return next;
    }
    const done = await finish(refund, "done", null);
    billingAlert("credit_auto_remainder_done", { orderId: order.orderId, code: String(refund.refundAmount), detail: "지급 전 일부 취소된 결제의 남은 금액을 자동 취소함" });
    return done;
  }

  function sendOnce(toss: TossPaymentClient, order: CreditOrderRecord, refund: CreditRefundRecord, resend: boolean): Promise<CreditRefundRecord> {
    const running = inflight.get(order.orderId);
    if (running) return running;
    const task = send(toss, order, refund, resend).finally(() => inflight.delete(order.orderId));
    inflight.set(order.orderId, task);
    return task;
  }

  return {
    async start(toss, order, payment) {
      try {
        const { remainder } = tossRemainder(payment);
        let refund: CreditRefundRecord;
        if (remainder > 0) {
          const recorded = await orders.requestAutoRemainder(order.orderId, remainder, CREDIT_AUTO_REMAINDER_REASON);
          if (recorded.outcome === "order_granted") {
            billingAlert("credit_auto_remainder_failed", { orderId: order.orderId, code: "order_granted", detail: "지급된 주문이라 자동 취소 대상 아님 — 확인 필요" });
            return;
          }
          if (recorded.outcome === "order_not_found") return;
          refund = recorded.refund;
        } else {
          // 전부 취소됨: 열린 기록이 있으면 닫는다(우리 취소가 반영됐거나 상점관리자가 취소).
          const existing = await orders.getRefundByKey(autoRemainderIdempotencyKey(order.orderId));
          if (!existing || (existing.status !== "requested" && existing.status !== "unknown")) return;
          refund = existing;
        }
        if (toss) await sendOnce(toss, order, refund, false);
      } catch (error) {
        console.error(`[creditAutoRemainder] 남은 금액 자동 취소 처리 실패(order ${order.orderId}) — tick이 다시 봄`, error instanceof Error ? error.message : "unknown");
      }
    },

    retry(toss, order, refund) {
      return sendOnce(toss, order, refund, refund.status === "unknown");
    },
  };
}
