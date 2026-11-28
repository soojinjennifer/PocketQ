import type { CheckoutResult } from "shared-types";
import type { BillingCheckoutRepository, PaymentOrderRecord } from "../../infrastructure/persistence/billingCheckoutRepository";
import type { BillingOpsRepository } from "../../infrastructure/persistence/billingOpsRepository";
import type { TossClientFactory } from "../../infrastructure/payments/toss/resolveTossClient";
import { isTossPaymentNotFound, type TossClient, type TossPayment } from "../../infrastructure/payments/toss/tossClient";
import type { CheckoutConfigResult } from "./checkoutAvailability";
import { STALE_CONFIRMING_MS } from "./checkoutService";
import { billingAlert } from "./opsAlert";
import { INFLIGHT_NOT_FOUND_GRACE_MS, NOT_FOUND_FAILURE_MESSAGE, type PaymentSettlement, type SettleOutcome } from "./paymentSettlement";
import { REFUND_RECHECK_MIN_AGE_MS, type RefundService } from "./refundService";

/**
 * 대사(reconciliation, L1 §6.5 "10분마다 pending/unknown 5분 이상", 계획 §4 "대사 잡"). 청구는 하지 않는다 — 조회와 반영만.
 * 1. 진행 중(pending·unknown) 주문 중 5분 넘은 것 → 조회로 kind별 반영(5분 넘게 NOT_FOUND면 실패 확정)
 * 2. 실패 주문 중 다시 볼 것(recheck_until 안, 또는 7일 안 1일 1회) → 토스가 DONE이면 복구(G3, QA LOW ④)
 * 3. 세션 고착(G4): processing·confirming 2분 넘게 멈췄는데 연결 주문이 끝났으면 세션 결과를 맞춘다
 * 4. 미확정(requested·unknown) 환불 → 조회로 확정, 30분 넘게 토스에 취소가 없으면 해제 + 알림(재전송 없음, QA MEDIUM-1)
 * 5. 중복 승인(duplicate) → 자동 전액 취소 + 알림(DQ-11). 실패한 주문은 대상에서 빠져 매 tick 재알림하지 않는다
 * 토스 키가 없으면(env 닫힘) 3만 한다(토스를 부르지 않는다).
 */
export const RECONCILE_BATCH_LIMIT = 50;

export interface ReconcileResult {
  checked: number;
  fixed: number;
}

export interface ReconcileService {
  run(): Promise<ReconcileResult>;
}

export interface ReconcileServiceDeps {
  repo: BillingCheckoutRepository;
  ops: BillingOpsRepository;
  settlement: PaymentSettlement;
  refund: RefundService;
  tossFactory: TossClientFactory;
  config: CheckoutConfigResult;
  clock: () => Date;
}

export function createReconcileService(deps: ReconcileServiceDeps): ReconcileService {
  const { repo, ops, settlement, refund, tossFactory, config, clock } = deps;

  /** 첫 결제·재결제 주문이면 연결된 세션을 결과에 맞춘다(갱신 주문은 세션이 없다). */
  async function syncSessions(order: PaymentOrderRecord, outcome: SettleOutcome): Promise<void> {
    if (order.kind === "renewal") return;
    let result: CheckoutResult | null = null;
    if (outcome.type === "paid" || outcome.type === "already_paid") result = await settlement.resultForPaidOrder(order);
    else if (outcome.type === "failed") result = { outcome: "payment_failed", failure: outcome.failure };
    if (!result) return;
    await repo.updateSessionsForOrder(order.id, { status: result.outcome === "succeeded" ? "succeeded" : "payment_failed", result });
  }

  function isFixed(outcome: SettleOutcome): boolean {
    return outcome.type === "paid" || outcome.type === "failed" || outcome.type === "already_paid";
  }

  function alertOnSystemFailure(order: PaymentOrderRecord, outcome: SettleOutcome): void {
    if (order.kind === "renewal" && outcome.type === "failed" && outcome.failure.code === "NOT_FOUND_PAYMENT") {
      billingAlert("renewal_system_failure", { orderId: order.orderId, subscriptionId: order.subscriptionId, code: "NOT_FOUND_PAYMENT" });
    }
  }

  async function settleInflight(toss: TossClient, result: ReconcileResult): Promise<void> {
    const orders = await ops.listStaleInflightOrders(new Date(clock().getTime() - INFLIGHT_NOT_FOUND_GRACE_MS), RECONCILE_BATCH_LIMIT);
    for (const order of orders) {
      result.checked += 1;
      try {
        if (order.status === "pending") await repo.markOrderUnknown(order.id, null);
        const outcome = await settlement.lookup(toss, { ...order, status: "unknown" }, null);
        alertOnSystemFailure(order, outcome);
        await syncSessions(order, outcome);
        if (isFixed(outcome)) result.fixed += 1;
      } catch (error) {
        billingAlert("job_failed", { orderId: order.orderId, detail: `대사(진행 중 주문): ${error instanceof Error ? error.message : "unknown"}` });
      }
    }
  }

  async function recheckFailed(toss: TossClient, result: ReconcileResult): Promise<void> {
    const now = clock();
    const orders = await ops.listFailedOrdersToRecheck(now, RECONCILE_BATCH_LIMIT);
    for (const order of orders) {
      result.checked += 1;
      try {
        let payment: TossPayment | null = null;
        try {
          payment = await toss.getPaymentByOrderId(order.orderId);
        } catch (error) {
          if (!isTossPaymentNotFound(error)) throw error;
        }
        if (payment?.status === "DONE") {
          const outcome = await settlement.applyPaid(order, payment, null);
          await syncSessions(order, outcome);
          if (outcome.type === "paid") result.fixed += 1;
          else billingAlert("paid_unapplied", { orderId: order.orderId, code: outcome.orderStatus });
        } else {
          await ops.touchOrderChecked(order.id, now);
        }
      } catch (error) {
        billingAlert("job_failed", { orderId: order.orderId, detail: `대사(실패 주문 재확인): ${error instanceof Error ? error.message : "unknown"}` });
      }
    }
  }

  async function repairSessions(result: ReconcileResult): Promise<void> {
    const sessions = await ops.listStuckSessions(new Date(clock().getTime() - STALE_CONFIRMING_MS), RECONCILE_BATCH_LIMIT);
    for (const session of sessions) {
      if (!session.paymentOrderId) continue;
      result.checked += 1;
      try {
        const order = await repo.getOrder(session.paymentOrderId);
        if (!order) continue;
        if (order.status === "paid" || order.status === "duplicate") {
          const paid = await settlement.resultForPaidOrder(order);
          if (!paid) continue;
          await repo.updateSession(session.id, { status: "succeeded", result: paid });
          result.fixed += 1;
        } else if (order.status === "failed") {
          await repo.updateSession(session.id, {
            status: "payment_failed",
            result: { outcome: "payment_failed", failure: { code: "PAYMENT_FAILED", message: NOT_FOUND_FAILURE_MESSAGE } },
          });
          result.fixed += 1;
        }
      } catch (error) {
        billingAlert("job_failed", { detail: `대사(세션 고착): ${error instanceof Error ? error.message : "unknown"}` });
      }
    }
  }

  async function resolveOpenRefunds(result: ReconcileResult): Promise<void> {
    const open = await ops.listOpenRefunds(new Date(clock().getTime() - REFUND_RECHECK_MIN_AGE_MS), RECONCILE_BATCH_LIMIT);
    for (const item of open) {
      result.checked += 1;
      try {
        const outcome = await refund.resolveOpen(item);
        if (outcome === "done" || outcome === "failed") result.fixed += 1;
      } catch (error) {
        billingAlert("job_failed", { detail: `대사(미확정 환불): ${error instanceof Error ? error.message : "unknown"}` });
      }
    }
  }

  async function refundDuplicates(result: ReconcileResult): Promise<void> {
    const orders = await ops.listDuplicateOrdersToRefund(RECONCILE_BATCH_LIMIT);
    for (const order of orders) {
      result.checked += 1;
      try {
        if ((await refund.refundDuplicate(order)) === "done") result.fixed += 1;
      } catch (error) {
        billingAlert("duplicate_refund_failed", { orderId: order.orderId, detail: error instanceof Error ? error.message : "unknown" });
      }
    }
  }

  return {
    async run() {
      const result: ReconcileResult = { checked: 0, fixed: 0 };
      if (config.ok) {
        const toss = tossFactory(config.config);
        await settleInflight(toss, result);
        await recheckFailed(toss, result);
      }
      await repairSessions(result);
      if (config.ok) {
        await resolveOpenRefunds(result);
        await refundDuplicates(result);
      }
      return result;
    },
  };
}
