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
import { TossApiError, sumDoneCancels, type TossClient, type TossPayment } from "../../infrastructure/payments/toss/tossClient";
import { AppError } from "../../shared/errors/AppError";
import type { AuthenticatedUser } from "../../shared/types/auth-user";
import type { CheckoutConfigResult } from "./checkoutAvailability";
import { maskForLog } from "./maskers";
import { billingAlert } from "./opsAlert";

/**
 * 환불(토스 결제 취소). 3-1 범위는 **정책 독립부**만이다(계획 §1, DQ-6·DQ-11): 금액 계산·청약철회 기간은 3-3(Q2).
 * - 관리자 수동 환불: 금액(없으면 남은 전액)·권한 조정(revoke_now / keep_until_period_end)을 관리자가 정한다. UI 없음.
 * - 중복 승인(duplicate) 자동 전액 취소: 구독은 바꾸지 않는다(entitlement none).
 *
 * 멱등·잠금: `billing_request_refund` RPC가 주문을 잠그고 남은 금액·진행 중 환불(requested·unknown = 주문별 잠금)을 확인한다.
 * 토스 취소 요청은 환불 행을 만든 요청이 **한 번만** 보낸다(Idempotency-Key = idempotency_key). 같은 키 재요청·대사는 다시 보내지 않고
 * 주문 조회로만 확정한다 — 취소 API의 Idempotency-Key 지원이 확인되기 전에는 재전송이 안전하다고 증명할 수 없기 때문이다(계획 R1).
 *
 * 미확정(requested·unknown) 환불의 출구(QA MEDIUM-1):
 * - 조회해서 토스에 이번 금액만큼 취소가 반영돼 있으면 → done
 * - 생성 뒤 REFUND_UNRESOLVED_RELEASE_MS(30분)가 지났는데도 토스에 취소가 없으면 → failed로 잠금을 풀고 `[billing-alert] refund_unresolved_released`
 *   (30분 = tick 10분 간격 3회, 취소 호출 타임아웃 65초보다 충분히 길다. 그때까지 취소가 없으면 그 요청은 반영되지 않은 것으로 본다.
 *    알림은 실제로 failed로 바꾼 호출만 1회 보내고, 중복 자동 취소는 duplicate_refund_failed 1건으로 합친다 — 3-2a §5)
 * - 그 전에는 unknown으로 둔다(재전송 없음). 같은 키 재호출과 tick(대사)이 이 판정을 다시 한다.
 * 토스 4xx는 곧바로 실패로 적지 않고 조회부터 한다(QA MEDIUM-3: ALREADY_CANCELED 계열이면 이미 취소된 것일 수 있다).
 */
export const REFUND_UNRESOLVED_RELEASE_MS = 30 * 60 * 1000;
/** 대사가 미확정 환불을 다시 보는 최소 나이(막 만든 요청은 그 요청이 처리 중이다). */
export const REFUND_RECHECK_MIN_AGE_MS = 2 * 60 * 1000;
export const UNRESOLVED_RELEASED_CODE = "UNRESOLVED_RELEASED";
export const DUPLICATE_REFUND_FAILED_ATTENTION = "duplicate_refund_failed";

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
  /** 미확정 환불 1건을 조회로 확정하거나(done) 기한이 지나면 해제(failed)한다. 대사가 부른다. 재전송하지 않는다. */
  resolveOpen(refund: OpenRefund): Promise<SystemRefundOutcome>;
}

export interface RefundServiceDeps {
  ops: BillingOpsRepository;
  tossFactory: TossClientFactory;
  config: CheckoutConfigResult;
  clock?: () => Date;
}

interface RefundJob {
  refundId: string;
  amount: number;
  idempotencyKey: string;
  reason: string;
  createdAt: Date;
  /** 중복 승인 자동 취소(system:duplicate). 기한 해제 알림은 호출 측의 duplicate_refund_failed 1건으로 합친다(3-2a §5). */
  duplicate: boolean;
}

/**
 * failed의 `transitioned`: 이 호출이 실제로 failed로 바꿨는지(applyRefund applied===true). 동시에 같은 환불을 정리한
 * 다른 호출(관리자 같은 키 재호출 ↔ tick)은 false라 알림을 다시 보내지 않는다(3-2a §5).
 */
type RefundResolution = { status: "done" | "unknown"; applied: ApplyRefundResult } | { status: "failed"; code: string; transitioned: boolean };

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
    return { status: "done", applied };
  }

  async function markUnknown(job: RefundJob): Promise<RefundResolution> {
    return { status: "unknown", applied: await ops.applyRefund({ refundId: job.refundId, status: "unknown", transactionKey: null, errorCode: null, rawResponse: null }) };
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

  /**
   * 미확정 환불을 조회로만 정리한다(재전송 없음). 반영됐으면 done, 기한(30분)이 지났는데 반영이 없으면 failed로 잠금 해제 + 알림,
   * 그 전이거나 조회 실패면 unknown.
   */
  async function confirmByLookup(toss: TossClient, order: OrderDetail, job: RefundJob): Promise<RefundResolution> {
    const looked = await lookupCovered(toss, order, job);
    if (looked?.covered) return markDone(job, looked.payment);
    if (looked && clock().getTime() - job.createdAt.getTime() >= REFUND_UNRESOLVED_RELEASE_MS) {
      const released = await ops.applyRefund({ refundId: job.refundId, status: "failed", transactionKey: null, errorCode: UNRESOLVED_RELEASED_CODE, rawResponse: null });
      if (!released.applied) {
        // 다른 호출이 먼저 정리했다 — 그 결과를 돌려주고 알림은 보내지 않는다(그 호출이 이미 보냈다).
        if (released.status === "done") return { status: "done", applied: released };
        return { status: "failed", code: UNRESOLVED_RELEASED_CODE, transitioned: false };
      }
      if (!job.duplicate) {
        billingAlert("refund_unresolved_released", { orderId: order.orderId, code: UNRESOLVED_RELEASED_CODE, detail: "환불 응답 미확정 30분 — 토스에 취소 없음, 잠금 해제" });
      }
      return { status: "failed", code: UNRESOLVED_RELEASED_CODE, transitioned: true };
    }
    return markUnknown(job);
  }

  /** 새로 만든 환불 요청을 토스에 한 번 보낸다. */
  async function execute(toss: TossClient, order: OrderDetail, job: RefundJob): Promise<RefundResolution> {
    const state: { tossCalled: boolean; definitiveFailure: string | null } = { tossCalled: false, definitiveFailure: null };
    try {
      let paymentKey = order.paymentKey;
      if (!paymentKey) {
        // 2단계 주문은 paymentKey를 주문에 남기지 않았다 → 조회로 얻는다.
        paymentKey = (await toss.getPaymentByOrderId(order.orderId)).paymentKey;
      }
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
        if (error instanceof TossApiError && error.status >= 400 && error.status < 500 && error.status !== 409 && error.status !== 429) {
          // 거절이어도 먼저 조회한다(이미 취소된 결제 등). 반영돼 있으면 done, 아니면 실패 확정.
          const looked = await lookupCovered(toss, order, job);
          if (looked?.covered) return markDone(job, looked.payment);
          if (!looked) return markUnknown(job);
          state.definitiveFailure = error.code;
          const marked = await ops.applyRefund({ refundId: job.refundId, status: "failed", transactionKey: null, errorCode: error.code, rawResponse: { code: error.code, status: error.status } });
          // 다른 호출이 먼저 done으로 정리했으면 그 결과를 따른다(기한 해제 경로와 같은 규칙).
          if (!marked.applied && marked.status === "done") return { status: "done", applied: marked };
          return { status: "failed", code: error.code, transitioned: marked.applied };
        }
        console.warn(`[refund] 취소 응답을 확인하지 못해 주문을 조회합니다(order ${order.orderId})`);
        await ops.applyRefund({ refundId: job.refundId, status: "unknown", transactionKey: null, errorCode: null, rawResponse: null });
        return confirmByLookup(toss, order, job);
      }
      return markDone(job, payment);
    } catch (error) {
      // 잠금 해제(R4): 실패가 확정됐으면 failed, 토스 호출 전이면 failed, 호출 뒤면 unknown(조회·기한 해제가 정리한다).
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
        // 그래도 남은 requested·unknown은 대사가 조회 → 30분 기한 해제로 정리한다.
        console.error(`[refund] 환불 잠금 해제 실패 — 대사가 정리합니다(order ${order.orderId})`, releaseError instanceof Error ? releaseError.message : "unknown");
      }
      throw error;
    }
  }

  async function startOrResume(
    toss: TossClient,
    order: OrderDetail,
    input: { amount: number | null; reason: string; requestedBy: string; action: RefundEntitlementAction; idempotencyKey: string },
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
      amount: requested.amount,
      idempotencyKey: input.idempotencyKey,
      reason: input.reason,
      createdAt: requested.createdAt ?? clock(),
      duplicate: input.requestedBy === "system:duplicate",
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
      // requested·unknown(앞 요청이 응답을 못 받았거나 도중에 죽음) → 재전송 없이 조회로 확정·기한 해제.
      resolution = await confirmByLookup(toss, order, job);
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
      });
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

    async resolveOpen(refund) {
      if (!config.ok) return "skipped";
      const toss = tossFactory(config.config);
      const order = await ops.getOrderDetail(refund.orderUuid);
      if (!order) return "skipped";
      const resolution = await confirmByLookup(toss, order, {
        refundId: refund.id,
        amount: refund.amount,
        idempotencyKey: refund.idempotencyKey,
        reason: refund.reason,
        createdAt: refund.createdAt,
        duplicate: refund.requestedBy === "system:duplicate",
      });
      // 중복 자동 취소의 기한 해제는 duplicate_refund_failed 1건만 보낸다(released 알림과 합침, 3-2a §5).
      if (resolution.status === "failed" && resolution.transitioned && refund.requestedBy === "system:duplicate") await markDuplicateFailed(order, resolution.code);
      return resolution.status;
    },
  };
}
