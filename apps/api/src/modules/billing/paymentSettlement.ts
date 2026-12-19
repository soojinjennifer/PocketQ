import type { BillingCardSummary, CheckoutResult } from "shared-types";
import type {
  BillingCheckoutRepository,
  PaymentOrderRecord,
  PaymentOrderStatus,
} from "../../infrastructure/persistence/billingCheckoutRepository";
import type { BillingOpsRepository } from "../../infrastructure/persistence/billingOpsRepository";
import { sanitizeTossPayment } from "../../infrastructure/payments/toss/sanitizeTossPayment";
import {
  TossApiError,
  isDefinitiveChargeFailure,
  isTossCredentialError,
  isTossPaymentNotFound,
  type TossClient,
  type TossPayment,
} from "../../infrastructure/payments/toss/tossClient";
import { billingDateForPeriodEnd, computeFirstPeriod, formatKstDate, type FirstPeriod } from "./billingPeriod";
import { billingAlert } from "./opsAlert";

/**
 * 결제 결과 반영 공통 모듈(계획 §2.1 `paymentSettlement`). checkout(첫 결제·재결제)·갱신·대사가 함께 쓴다.
 * 2단계 checkoutService의 settleSuccess/settleFailure/resolveByLookup/charge를 **주문 kind별 RPC 분기**로 일반화했다.
 *
 * 원칙(L1 §6.5): 응답을 못 받았으면 unknown으로 두고 orderId로 조회한다. **조회로 확인하기 전에는 다시 청구하지 않는다.**
 * 이 모듈은 세션(billing_checkout_sessions)을 건드리지 않는다 — 화면 결과(세션)는 호출 측(checkoutService·reconcile)이 정한다.
 *
 * kind별 반영
 * - initial, retry(구독 incomplete) → 2단계 RPC `billing_apply_initial_payment`. 주문이 이미 failed면(QA LOW ④) `billing_recover_paid_order`(G3)
 * - renewal, retry(구독 past_due 등) → `billing_recover_paid_order`(갱신 규칙, 기간 연속·중복이면 duplicate)
 * - 실패: renewal → `billing_mark_renewal_failed`(past_due), 그 밖 → 2단계 `billing_mark_payment_failed`
 */

export const INFLIGHT_NOT_FOUND_GRACE_MS = 5 * 60 * 1000;
export const NOT_FOUND_FAILURE_MESSAGE = "결제가 완료되지 않았어요. 다시 시도해 주세요.";
export const PROVIDER_FAILURE_MESSAGE = "결제 서비스에 일시적인 문제가 있어요.";
const FAILED_PAYMENT_STATUSES = new Set(["ABORTED", "EXPIRED"]);
const PAID_LIKE: ReadonlySet<PaymentOrderStatus> = new Set(["paid", "duplicate", "canceled", "partial_canceled"]);

export type PaidApplication =
  | {
      type: "paid";
      approvedAt: Date;
      /** 이 주문이 같은 기간 중복 승인이라 환불 대상이 됐다(DQ-11). */
      duplicate: boolean;
      /** 첫 결제 규칙으로 반영했으면 그 기간(2단계 응답 형식 유지용). */
      firstPeriod: FirstPeriod | null;
    }
  | { type: "paid_unapplied"; orderStatus: PaymentOrderStatus | null };

export type SettleOutcome =
  | PaidApplication
  | { type: "failed"; failure: { code: string; message: string }; credential: boolean }
  | { type: "already_paid" }
  | { type: "unresolved" };

export interface PaymentSettlementDeps {
  repo: BillingCheckoutRepository;
  ops: BillingOpsRepository;
  clock: () => Date;
}

export interface PaymentSettlement {
  applyPaid(order: PaymentOrderRecord, payment: TossPayment, attemptId: string | null): Promise<PaidApplication>;
  applyFailed(
    order: PaymentOrderRecord,
    attemptId: string | null,
    failure: { code: string; message: string },
    rawResponse: unknown,
  ): Promise<{ type: "failed"; failure: { code: string; message: string } } | { type: "already_paid" }>;
  /** 토스에 orderId로 조회해 정리한다(재청구 없음). */
  lookup(toss: TossClient, order: PaymentOrderRecord, attemptId: string | null): Promise<SettleOutcome>;
  /** 빌링 결제 1회(Idempotency-Key = orderId). */
  charge(toss: TossClient, order: PaymentOrderRecord, billingKey: string, customerKey: string): Promise<SettleOutcome>;
  /** 결제된 주문의 화면 결과(진행 중 구독의 현재 기간). 구독이 아직 incomplete면 null. */
  resultForPaidOrder(order: Pick<PaymentOrderRecord, "userId">): Promise<CheckoutResult | null>;
}

function approvedAtOf(payment: TossPayment, clock: () => Date): Date {
  const parsed = payment.approvedAt ? new Date(payment.approvedAt) : null;
  return parsed && !Number.isNaN(parsed.getTime()) ? parsed : clock();
}

export function createPaymentSettlement({ repo, ops, clock }: PaymentSettlementDeps): PaymentSettlement {
  async function recordDetails(order: PaymentOrderRecord, payment: TossPayment): Promise<void> {
    try {
      await ops.recordPaymentDetails(order.id, { paymentKey: payment.paymentKey, receiptUrl: payment.receiptUrl, approvedAmount: payment.totalAmount });
    } catch (error) {
      // 영수증·환불용 부가 정보다. 실패해도 결제 반영은 끝났으므로 로그만 남긴다(환불은 조회로 paymentKey를 다시 얻는다).
      console.warn(`[settlement] 승인 정보 기록 실패(order ${order.orderId})`, error instanceof Error ? error.message : "unknown");
    }
  }

  async function usesFirstPaymentRule(order: PaymentOrderRecord): Promise<boolean> {
    if (order.kind === "initial") return true;
    if (order.kind === "renewal") return false;
    // 탈퇴 회원(user_id null)의 주문은 회원으로 찾을 수 없으므로 구독 id로 읽는다.
    if (order.userId === null) {
      const byId = await ops.getSubscription(order.subscriptionId);
      return byId?.status === "incomplete";
    }
    const subscription = await repo.getInProgressSubscription(order.userId);
    return subscription?.id === order.subscriptionId && subscription.status === "incomplete";
  }

  async function recover(order: PaymentOrderRecord, payment: TossPayment, attemptId: string | null, approvedAt: Date): Promise<PaidApplication> {
    const period = computeFirstPeriod(approvedAt);
    const result = await ops.applyPaidOrder({
      orderUuid: order.id,
      paymentKey: payment.paymentKey,
      approvedAt,
      periodEnd: period.periodEnd,
      anchorDay: period.anchorDay,
      receiptUrl: payment.receiptUrl,
      amount: payment.totalAmount,
      attemptId,
      rawResponse: sanitizeTossPayment(payment),
    });
    if (result.applied && result.duplicate) {
      billingAlert("duplicate_paid", { orderId: order.orderId, userId: order.userId, subscriptionId: order.subscriptionId });
      return { type: "paid", approvedAt, duplicate: true, firstPeriod: null };
    }
    if (result.applied) {
      if (!result.subscriptionExtended) billingAlert("period_mismatch", { orderId: order.orderId, subscriptionId: order.subscriptionId });
      return { type: "paid", approvedAt, duplicate: false, firstPeriod: null };
    }
    if (result.orderStatus && PAID_LIKE.has(result.orderStatus)) {
      return { type: "paid", approvedAt, duplicate: result.orderStatus === "duplicate", firstPeriod: null };
    }
    return { type: "paid_unapplied", orderStatus: result.orderStatus };
  }

  const settlement: PaymentSettlement = {
    async applyPaid(order, payment, attemptId) {
      const approvedAt = approvedAtOf(payment, clock);
      if (payment.totalAmount !== null && payment.totalAmount !== order.amount) {
        billingAlert("amount_mismatch", { orderId: order.orderId, detail: "승인 금액이 주문 금액과 다릅니다" });
      }
      if (!(await usesFirstPaymentRule(order))) return recover(order, payment, attemptId, approvedAt);

      const period = computeFirstPeriod(approvedAt);
      if (period.periodEnd.getTime() !== order.periodEnd.getTime()) {
        // Q-O8: 미리보기·주문 생성 뒤 KST 날짜가 바뀌었다. 결제는 진행하고 실제 승인 시각 기준 값을 쓴다.
        console.warn(`[checkout] 승인 시각 기준 이용 기간이 주문 생성 때와 달라 실제 값으로 반영합니다(order ${order.orderId}).`);
      }
      const applied = await repo.applyInitialPayment({
        orderUuid: order.id,
        paymentKey: payment.paymentKey,
        approvedAt,
        periodEnd: period.periodEnd,
        anchorDay: period.anchorDay,
        attemptId,
        rawResponse: sanitizeTossPayment(payment),
      });
      if (applied.applied) {
        if (!applied.subscriptionActivated) {
          console.error(`[checkout] 결제는 반영됐지만 구독이 incomplete가 아니어서 활성화하지 못했습니다(order ${order.orderId}) — 운영 확인 필요`);
        }
        await recordDetails(order, payment);
        return { type: "paid", approvedAt, duplicate: false, firstPeriod: period };
      }
      if (applied.orderStatus === "paid") return { type: "paid", approvedAt, duplicate: false, firstPeriod: period };
      if (applied.orderStatus === "failed") {
        // QA LOW ④/G3: 실패로 확정했던 주문이 토스에서는 승인됐다 → 복구 RPC로 반영(구독이 이미 다른 주문으로 활성이면 duplicate).
        console.warn(`[settlement] 실패 주문이 토스에서 승인돼 복구합니다(order ${order.orderId})`);
        return recover(order, payment, attemptId, approvedAt);
      }
      if (applied.orderStatus && PAID_LIKE.has(applied.orderStatus)) return { type: "paid", approvedAt, duplicate: applied.orderStatus === "duplicate", firstPeriod: null };
      return { type: "paid_unapplied", orderStatus: applied.orderStatus };
    },

    async applyFailed(order, attemptId, failure, rawResponse) {
      const marked =
        order.kind === "renewal"
          ? await ops.markRenewalFailed({ orderUuid: order.id, attemptId, errorCode: failure.code, errorMessage: failure.message, rawResponse })
          : await repo.markPaymentFailed({ orderUuid: order.id, attemptId, errorCode: failure.code, errorMessage: failure.message, rawResponse });
      // 다른 요청이 먼저 성공을 반영했다(웹훅·대사·동시 확인). 실패로 덮지 않는다.
      if (!marked.applied && marked.orderStatus && PAID_LIKE.has(marked.orderStatus)) return { type: "already_paid" };
      return { type: "failed", failure };
    },

    async lookup(toss, order, attemptId) {
      let payment: TossPayment;
      try {
        payment = await toss.getPaymentByOrderId(order.orderId);
      } catch (error) {
        if (isTossPaymentNotFound(error)) {
          if (clock().getTime() - order.createdAt.getTime() >= INFLIGHT_NOT_FOUND_GRACE_MS) {
            const failed = await settlement.applyFailed(order, attemptId, { code: "NOT_FOUND_PAYMENT", message: NOT_FOUND_FAILURE_MESSAGE }, null);
            return failed.type === "failed" ? { ...failed, credential: false } : failed;
          }
          return { type: "unresolved" };
        }
        console.error(`[settlement] 주문 조회 실패 — 처리 중으로 둡니다(order ${order.orderId})`, error instanceof Error ? error.message : "unknown");
        return { type: "unresolved" };
      }
      if (payment.status === "DONE") return settlement.applyPaid(order, payment, attemptId);
      if (payment.status && FAILED_PAYMENT_STATUSES.has(payment.status)) {
        const failed = await settlement.applyFailed(
          order,
          attemptId,
          payment.failure ?? { code: payment.status, message: NOT_FOUND_FAILURE_MESSAGE },
          sanitizeTossPayment(payment),
        );
        return failed.type === "failed" ? { ...failed, credential: false } : failed;
      }
      return { type: "unresolved" };
    },

    async charge(toss, order, billingKey, customerKey) {
      const attemptId = await repo.insertAttempt(order.id, order.orderId);
      let payment: TossPayment;
      try {
        payment = await toss.chargeBilling({
          billingKey,
          customerKey,
          amount: order.amount,
          orderId: order.orderId,
          orderName: order.orderName ?? "수풀잉 구독",
          idempotencyKey: order.orderId,
        });
      } catch (error) {
        if (error instanceof TossApiError && isTossCredentialError(error)) {
          console.error(`[checkout] 토스 인증 오류(${error.code}) — 결제 키 설정을 확인하세요(order ${order.orderId})`);
          const failed = await settlement.applyFailed(order, attemptId, { code: error.code, message: PROVIDER_FAILURE_MESSAGE }, null);
          return failed.type === "failed" ? { ...failed, credential: true } : failed;
        }
        if (error instanceof TossApiError && isDefinitiveChargeFailure(error)) {
          const failed = await settlement.applyFailed(order, attemptId, { code: error.code, message: error.message }, { code: error.code, status: error.status });
          return failed.type === "failed" ? { ...failed, credential: false } : failed;
        }
        // 타임아웃·네트워크·5xx·처리 중(409): 결제됐는지 모른다 → unknown으로 두고 조회 1회.
        console.warn(`[checkout] 결제 응답을 확인하지 못해 주문을 조회합니다(order ${order.orderId})`);
        await repo.markOrderUnknown(order.id, attemptId);
        return settlement.lookup(toss, order, attemptId);
      }
      if (payment.status === "DONE") return settlement.applyPaid(order, payment, attemptId);
      if (payment.status && FAILED_PAYMENT_STATUSES.has(payment.status)) {
        const failed = await settlement.applyFailed(
          order,
          attemptId,
          payment.failure ?? { code: payment.status, message: NOT_FOUND_FAILURE_MESSAGE },
          sanitizeTossPayment(payment),
        );
        return failed.type === "failed" ? { ...failed, credential: false } : failed;
      }
      await repo.markOrderUnknown(order.id, attemptId);
      return settlement.lookup(toss, order, attemptId);
    },

    async resultForPaidOrder(order) {
      // 탈퇴 회원에게 돌려줄 결제 화면 결과는 없다(세션은 그대로 둔다).
      if (order.userId === null) return null;
      const subscription = await repo.getInProgressSubscription(order.userId);
      if (!subscription || subscription.status === "incomplete" || !subscription.currentPeriodEnd) return null;
      const period = subscription.currentPeriodEnd;
      const method = subscription.billingMethodId ? await repo.getBillingMethod(subscription.billingMethodId) : null;
      const card: BillingCardSummary = { company: method?.cardCompany ?? null, numberMasked: method?.cardNumberMasked ?? null };
      return {
        outcome: "succeeded",
        subscription: { currentPeriodEnd: period.toISOString(), nextBillingDate: formatKstDate(billingDateForPeriodEnd(period)) },
        card,
      };
    },
  };
  return settlement;
}
