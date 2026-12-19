import type { BasicRefundBasis, BillingRefundQuoteResponse, CancelImmediateResponse, ImmediateRefundStatus } from "shared-types";
import type { BasicRefundRepository, TerminateResult } from "../../infrastructure/persistence/basicRefundRepository";
import type { BillingCheckoutRepository } from "../../infrastructure/persistence/billingCheckoutRepository";
import type { BillingOpsRepository, ManagedSubscription } from "../../infrastructure/persistence/billingOpsRepository";
import { AppError } from "../../shared/errors/AppError";
import type { AuthenticatedUser } from "../../shared/types/auth-user";
import { computeTerminationQuote, quoteDriftTolerance } from "./basicRefundRules";
import type { ExpiryService } from "./expiryService";
import { maskForLog } from "./maskers";
import type { RefundService, SystemRefundOutcome } from "./refundService";
import { lastDayOf } from "./renewalRules";

/**
 * Basic 즉시 중도해지·환불(정책 2026-12 §2.1·§9, 약관 v1.2 제6조의5 제2호·제6조의7).
 * - 견적(`quote`): 지금 시각으로 `basicRefundRules`를 계산해 보여 준다(DB 변경 없음).
 * - 신청(`cancelImmediate`): RPC `billing_user_terminate_and_refund`가 **요청 접수 시각**으로 금액을 확정하고, 권한 종료·다음 결제 중단·
 *   환불 요청 행을 한 트랜잭션으로 만든다. 그 뒤 토스 취소를 바로 실행한다. 실패해도 권한은 끝난 채이고 금액은 고정이다 —
 *   결과를 모르면 unknown(대사가 같은 키로 재전송), 거절이면 failed + `user_refund_failed`(수동 처리).
 * - 같은 Idempotency-Key 재요청·다른 키 연타는 저장된 접수를 돌려준다(토스를 다시 부르지 않는다 — 미확정 행은 대사가 정리).
 * - `expectedAmount`·`expectedBasis`(사용자가 확인한 견적)가 오면, 아직 열린 구독일 때 접수 시각으로 같은 규칙을 먼저 계산한다.
 *   근거가 바뀌었거나(full_unused ↔ prorated) 금액이 본 금액보다 회차 10분어치(`quoteDriftTolerance`)를 넘게 줄었을 때만 해지하지 않고
 *   409 `quote_changed` + 새 견적(`details.quote`)을 돌려준다. 그 밖의 작은 차이(비례 환불은 매초 줄어든다)는 접수 시각 금액으로 확정한다.
 *   이미 끝난 구독(재요청)은 비교하지 않고 저장된 접수를 돌려준다.
 * - 서버 플래그(`USER_IMMEDIATE_REFUND_ENABLED`)가 꺼져 있으면 두 엔드포인트 모두 404 `immediate_refund_unavailable`.
 */

export interface BasicRefundService {
  readonly enabled: boolean;
  quote(user: AuthenticatedUser): Promise<BillingRefundQuoteResponse>;
  cancelImmediate(user: AuthenticatedUser, idempotencyKey: string, expected?: ExpectedQuote): Promise<CancelImmediateResponse>;
}

/** 사용자가 확인 화면에서 본 견적(둘 다 선택). */
export interface ExpectedQuote {
  amount?: number;
  basis?: BasicRefundBasis;
}

export interface BasicRefundServiceDeps {
  enabled: boolean;
  repo: BasicRefundRepository;
  checkoutRepo: BillingCheckoutRepository;
  ops: BillingOpsRepository;
  refund: RefundService;
  expiry: ExpiryService;
  clock: () => Date;
}

const UNAVAILABLE_MESSAGE = "지금은 즉시 해지·환불을 신청할 수 없어요. 자동갱신 해지를 이용하거나 고객센터로 문의해 주세요.";
const NOT_CANCELLABLE_MESSAGE = "지금은 즉시 해지할 수 있는 이용 기간이 없어요.";

const DONE_MESSAGE = "Basic 이용이 끝났고, 결제한 카드의 승인 취소가 완료됐어요. 카드사에 따라 명세서 반영까지 시간이 걸릴 수 있어요.";
const PROCESSING_MESSAGE = "Basic 이용이 끝났고, 결제한 카드의 승인 취소를 요청했어요. 처리 결과는 결제 내역에서 확인할 수 있어요.";
const ATTENTION_MESSAGE = "Basic 이용이 끝났어요. 카드 승인 취소가 바로 끝나지 않아 담당자가 확인한 뒤 환불해 드려요. 환불 금액은 신청한 때 기준으로 정해졌어요.";
const NONE_MESSAGE = "Basic 이용이 끝났어요. 이번 해지로 환불할 금액은 없어요.";

const STATUS_MESSAGE: Record<ImmediateRefundStatus, string> = {
  done: DONE_MESSAGE,
  processing: PROCESSING_MESSAGE,
  attention: ATTENTION_MESSAGE,
  none: NONE_MESSAGE,
};

function aggregateStatus(statuses: readonly string[]): ImmediateRefundStatus {
  if (statuses.length === 0) return "none";
  if (statuses.some((status) => status === "failed")) return "attention";
  if (statuses.every((status) => status === "done")) return "done";
  return "processing";
}

function outcomeError(outcome: TerminateResult["outcome"]): AppError | null {
  switch (outcome) {
    case "created":
    case "existing":
    case "already":
      return null;
    case "not_found":
      return new AppError("subscription_not_found", "이용 중인 구독이 없어요.", 404);
    case "managed_by_app_store":
      return new AppError("managed_by_app_store", "App Store에서 결제한 구독은 App Store에서 해지·환불을 요청할 수 있어요.", 409);
    case "not_cancellable":
    case "no_paid_cycle":
      return new AppError("not_cancellable", NOT_CANCELLABLE_MESSAGE, 409);
    case "refund_in_progress":
      return new AppError("refund_in_progress", "이미 진행 중인 환불이 있어요. 잠시 후 다시 확인해 주세요.", 409);
    case "key_conflict":
      return new AppError("conflict", "요청을 처리하지 못했어요. 화면을 새로 고친 뒤 다시 시도해 주세요.", 409);
  }
}

export function createBasicRefundService(deps: BasicRefundServiceDeps): BasicRefundService {
  const { enabled, repo, checkoutRepo, ops, refund, expiry, clock } = deps;

  function requireEnabled(): void {
    if (!enabled) throw new AppError("immediate_refund_unavailable", UNAVAILABLE_MESSAGE, 404);
  }

  async function lazyExpire(userId: string): Promise<void> {
    try {
      await expiry.expireForUser(userId);
    } catch (error) {
      console.error("[billing-refund] 지연 만료 처리 실패 — 요청은 계속합니다", error instanceof Error ? error.message : "unknown");
    }
  }

  function isOpenToss(sub: ManagedSubscription, now: Date): boolean {
    const open = sub.status === "active" || sub.status === "cancel_scheduled" || sub.status === "past_due";
    return sub.provider === "toss" && open && sub.currentPeriodEnd !== null && now.getTime() < sub.currentPeriodEnd.getTime();
  }

  async function requireOpenTossSubscription(userId: string, now: Date): Promise<ManagedSubscription> {
    const sub = await ops.getLatestSubscription(userId);
    if (!sub) throw new AppError("subscription_not_found", "이용 중인 구독이 없어요.", 404);
    if (sub.provider !== "toss") throw new AppError("managed_by_app_store", "App Store에서 결제한 구독은 App Store에서 해지·환불을 요청할 수 있어요.", 409);
    if (!isOpenToss(sub, now)) throw new AppError("not_cancellable", NOT_CANCELLABLE_MESSAGE, 409);
    return sub;
  }

  /** `now` 기준 견적. RPC가 같은 규칙(`basicRefundRules`)으로 접수 금액을 정한다. 대상 회차가 없으면 null. */
  async function buildQuote(sub: ManagedSubscription, now: Date): Promise<{ quote: BillingRefundQuoteResponse; tolerance: number } | null> {
    const [cycles, method] = await Promise.all([
      repo.listRefundCycles(sub.id, now),
      sub.billingMethodId ? checkoutRepo.getBillingMethod(sub.billingMethodId) : Promise.resolve(null),
    ]);
    const quote = computeTerminationQuote(cycles, now);
    if (quote.basis === null || quote.cycleEnd === null) return null;
    const tolerance = quoteDriftTolerance(cycles, now);
    // 7일 기한은 가장 최근 결제 회차 기준으로 보여 준다(갱신 직후 해지면 새 회차).
    const latest = quote.cycles[quote.cycles.length - 1];
    return {
      tolerance,
      quote: {
      amount: quote.amount,
      basis: quote.basis,
      remainingSeconds: quote.remainingSeconds,
      periodEnd: quote.cycleEnd.toISOString(),
      periodLastDay: lastDayOf(quote.cycleEnd),
      quotedAt: now.toISOString(),
      fullRefundDeadline: (latest?.fullRefundDeadline ?? now).toISOString(),
      refundMethod: "card_cancel",
      card: method ? { company: method.cardCompany, numberMasked: method.cardNumberMasked } : null,
      },
    };
  }

  /**
   * 사용자가 본 견적에서 근거가 바뀌었거나 금액이 허용 차이(회차 10분어치)를 넘게 줄었으면 해지 전에 멈춘다. 늘어난 경우는 멈추지 않는다.
   * 열린 구독이 아니면(이미 해지된 재요청 등) 비교하지 않는다 — RPC가 저장된 접수(existing·already)나 정확한 거절 사유를 돌려준다.
   */
  async function assertQuoteAcceptable(userId: string, requestedAt: Date, expected: ExpectedQuote): Promise<void> {
    const sub = await ops.getLatestSubscription(userId);
    if (!sub || !isOpenToss(sub, requestedAt)) return;
    const built = await buildQuote(sub, requestedAt);
    if (!built) return;
    const { quote: current, tolerance } = built;
    const basisChanged = expected.basis !== undefined && expected.basis !== current.basis;
    const droppedTooMuch = expected.amount !== undefined && current.amount < expected.amount - tolerance;
    if (!basisChanged && !droppedTooMuch) return;
    console.info(
      `[billing-refund] ${JSON.stringify({ user: maskForLog(userId), outcome: "quote_changed", expectedAmount: expected.amount ?? null, expectedBasis: expected.basis ?? null, amount: current.amount, basis: current.basis, tolerance })}`,
    );
    throw new AppError("quote_changed", "환불 예정 금액이 바뀌었어요. 바뀐 금액을 확인한 뒤 다시 신청해 주세요.", 409, { quote: current });
  }

  return {
    enabled,

    async quote(user) {
      requireEnabled();
      await lazyExpire(user.id);
      const now = clock();
      const sub = await requireOpenTossSubscription(user.id, now);
      const built = await buildQuote(sub, now);
      if (!built) throw new AppError("not_cancellable", NOT_CANCELLABLE_MESSAGE, 409);
      return built.quote;
    },

    async cancelImmediate(user, idempotencyKey, expected) {
      requireEnabled();
      await lazyExpire(user.id);
      // 접수 시각 = 이 요청을 받은 시각. 이 값으로 RPC가 금액을 확정한다(처리 지연으로 줄지 않는다).
      const requestedAt = clock();
      if (expected && (expected.amount !== undefined || expected.basis !== undefined)) await assertQuoteAcceptable(user.id, requestedAt, expected);
      const result = await repo.terminateAndRefund(user.id, requestedAt, idempotencyKey);
      const error = outcomeError(result.outcome);
      if (error) throw error;
      if (!result.requestedAt || !result.basis) throw new Error("[billing-refund] 즉시 해지 응답이 올바르지 않습니다.");

      const statuses: string[] = [];
      if (result.outcome === "created") {
        for (const row of result.refunds) {
          if (row.status !== "requested") {
            statuses.push(row.status);
            continue;
          }
          const outcome: SystemRefundOutcome = await refund.executeUserRefund({
            refundId: row.refundId,
            orderUuid: row.orderUuid,
            amount: row.amount,
            idempotencyKey: row.idempotencyKey,
            reason: row.reason,
            createdAt: row.createdAt,
          });
          statuses.push(outcome === "skipped" ? "requested" : outcome);
        }
      } else {
        statuses.push(...result.refunds.map((row) => row.status));
      }
      const refundStatus = aggregateStatus(statuses);
      console.info(
        `[billing-refund] ${JSON.stringify({ user: maskForLog(user.id), outcome: result.outcome, amount: result.totalAmount, basis: result.basis, refundStatus })}`,
      );
      return {
        status: "refunded",
        requestedAt: result.requestedAt.toISOString(),
        amount: result.totalAmount,
        basis: result.basis,
        remainingSeconds: result.remainingSeconds,
        refundStatus,
        message: STATUS_MESSAGE[refundStatus],
      };
    },
  };
}
