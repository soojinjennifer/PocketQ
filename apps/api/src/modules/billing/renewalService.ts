import type { BillingCheckoutRepository, PaymentOrderRecord } from "../../infrastructure/persistence/billingCheckoutRepository";
import type { BillingOpsRepository, ManagedSubscription } from "../../infrastructure/persistence/billingOpsRepository";
import type { TossClientFactory } from "../../infrastructure/payments/toss/resolveTossClient";
import type { TossClient } from "../../infrastructure/payments/toss/tossClient";
import { TOSS_LONG_TIMEOUT_MS, TOSS_LOOKUP_TIMEOUT_MS } from "../../infrastructure/payments/toss/tossTimeouts";
import type { CheckoutConfigResult, CheckoutRuntimeConfig } from "./checkoutAvailability";
import { maskForLog } from "./maskers";
import { billingAlert } from "./opsAlert";
import { INFLIGHT_NOT_FOUND_GRACE_MS, type PaymentSettlement, type SettleOutcome } from "./paymentSettlement";
import { nextPeriodEnd, renewalOrderId } from "./renewalRules";
import { billingKeyAad, createSecretBox } from "./secretBox";

/**
 * 정기결제(갱신) 잡(계획 §3, L1 §5.2·§6.3). 토스는 일정을 관리하지 않으므로 서버가 대상을 골라 빌링 결제를 호출한다.
 *
 * 스위치(계획 §7.3, 기본 닫힘): env `BILLING_RENEWALS_ENABLED=true` **그리고** 결제 env 설정 유효(토스 키·암호화 키)
 * **그리고** DB `renewals_enabled=true`일 때만 대상을 본다. `renewal_dry_run=true`(DB 기본)면 대상·금액만 로그·응답에 남기고 청구하지 않는다.
 *
 * 이중 청구 방지(§3.2): tick lease(billingJobs) → 구독마다 claim RPC(행 잠금, 해지 예약·카드·보호자 동의 재확인, 기간당 주문 1건)
 * → Idempotency-Key = orderId(결정적 orderId) → 응답 유실이면 조회만. 자동 재시도는 하지 않는다(L0 범위 제외, DQ-8): 카드 거절이든
 * 시스템 원인이든 past_due로 두고 시스템 원인은 운영 알림만 보낸다.
 */
export const RENEWAL_BATCH_LIMIT = 50;
/** 갱신 1건의 토스 최악 소요: 승인 타임아웃 뒤 조회 1회(3-2a T1-a). tick 예산 판단에 쓴다. */
export const RENEWAL_CHARGE_WORST_MS = TOSS_LONG_TIMEOUT_MS + TOSS_LOOKUP_TIMEOUT_MS;

export interface RenewalRunResult {
  due: number;
  charged: number;
  failed: number;
  unknown: number;
  skipped: number;
  dryRun: boolean;
  enabled: boolean;
}

export type RenewalOutcome = "charged" | "failed" | "unknown" | "skipped";

/** tick 시간 예산(3-2a T1-a). 없으면 예산 없이 끝까지 돈다. */
export interface RenewalRunBudget {
  startedAt: Date;
  budgetMs: number;
}

export interface RenewalService {
  /** 갱신 스위치 상태. enabled=false면 아무것도 하지 않는다. */
  switchState(): Promise<{ enabled: boolean; dryRun: boolean }>;
  /** budget을 주면 `경과 + 청구 1건 최악(승인 65초 + 조회 30초 = 95초) > 예산`일 때 새 청구를 시작하지 않는다(남은 구독은 skipped, 다음 tick). */
  runDue(budget?: RenewalRunBudget): Promise<RenewalRunResult>;
  /** 구독 1건 즉시 갱신(해지 취소 due_now). 스위치가 닫혔거나 dry-run이면 skipped. */
  renewSubscription(subscriptionId: string): Promise<RenewalOutcome>;
}

export interface RenewalServiceDeps {
  repo: BillingCheckoutRepository;
  ops: BillingOpsRepository;
  settlement: PaymentSettlement;
  tossFactory: TossClientFactory;
  config: CheckoutConfigResult;
  envEnabled: boolean;
  clock: () => Date;
}

const PLAN_ID = "basic_monthly";

export function createRenewalService(deps: RenewalServiceDeps): RenewalService {
  const { repo, ops, settlement, tossFactory, config, envEnabled, clock } = deps;

  async function switchState(): Promise<{ enabled: boolean; dryRun: boolean }> {
    if (!envEnabled || !config.ok) return { enabled: false, dryRun: true };
    const settings = await ops.getOpsSettings();
    if (!settings?.renewalsEnabled) return { enabled: false, dryRun: true };
    return { enabled: true, dryRun: settings.renewalDryRun };
  }

  function outcomeOf(order: PaymentOrderRecord, outcome: SettleOutcome): RenewalOutcome {
    switch (outcome.type) {
      case "paid":
      case "already_paid":
        return "charged";
      case "failed":
        if (outcome.credential || outcome.failure.code === "NOT_FOUND_PAYMENT") {
          // 시스템 원인(우리 키·응답 유실). DQ-8 결정 전까지 자동 재시도 없이 past_due + 알림.
          billingAlert("renewal_system_failure", { orderId: order.orderId, subscriptionId: order.subscriptionId, code: outcome.failure.code });
        }
        return "failed";
      case "paid_unapplied":
        billingAlert("paid_unapplied", { orderId: order.orderId, code: outcome.orderStatus });
        return "unknown";
      case "unresolved":
        return "unknown";
    }
  }

  async function renewOne(runtime: CheckoutRuntimeConfig, toss: TossClient, sub: ManagedSubscription): Promise<RenewalOutcome> {
    if (!sub.currentPeriodEnd || !sub.billingAnchorDay) {
      billingAlert("period_mismatch", { subscriptionId: sub.id, detail: "갱신 대상인데 기간·기준일이 없음" });
      return "skipped";
    }
    const plan = await repo.getPlan(sub.planId || PLAN_ID);
    if (!plan?.isActive) {
      billingAlert("job_failed", { subscriptionId: sub.id, detail: "활성 플랜 없음" });
      return "skipped";
    }
    const [method, profile] = await Promise.all([sub.billingMethodId ? repo.getBillingMethod(sub.billingMethodId) : Promise.resolve(null), repo.getProfile(sub.userId)]);
    const periodStart = sub.currentPeriodEnd;
    const claim = await ops.claimRenewal({
      subscriptionId: sub.id,
      now: clock(),
      orderId: renewalOrderId(sub.id, periodStart),
      amount: plan.amount,
      orderName: `수풀잉 ${plan.name} 1개월`,
      periodEnd: nextPeriodEnd(periodStart, sub.billingAnchorDay),
    });
    switch (claim.outcome) {
      case "no_card":
        billingAlert("renewal_no_card", { subscriptionId: sub.id, userId: sub.userId });
        return "failed";
      case "guardian_missing":
        billingAlert("renewal_guardian_missing", { subscriptionId: sub.id, userId: sub.userId });
        return "failed";
      case "claimed":
      case "existing":
        break;
      default:
        return "skipped";
    }
    const order = claim.orderUuid ? await repo.getOrder(claim.orderUuid) : null;
    if (!order) return "skipped";
    if (claim.outcome === "existing") {
      if (order.status === "paid" || order.status === "duplicate") return "charged";
      if (order.status === "failed") return "failed";
      // 막 만든 pending(5분 이내)은 다른 실행이 토스에 요청 중일 수 있다 → 건드리지 않는다. 그 밖은 조회만(재청구 없음).
      if (order.status === "pending" && clock().getTime() - order.createdAt.getTime() < INFLIGHT_NOT_FOUND_GRACE_MS) return "skipped";
      if (order.status !== "pending" && order.status !== "unknown") return "skipped";
      await repo.markOrderUnknown(order.id, null);
      return outcomeOf(order, await settlement.lookup(toss, { ...order, status: "unknown" }, null));
    }
    if (method?.status !== "active" || !profile?.customerKey) {
      // claim이 카드를 확인했으므로 드문 경합이다. 청구하지 않고 대사(5분 뒤 조회 → NOT_FOUND → 실패)에 맡긴다.
      billingAlert("renewal_no_card", { subscriptionId: sub.id, orderId: order.orderId, detail: "claim 뒤 카드·customerKey 없음" });
      return "unknown";
    }
    const billingKey = createSecretBox(runtime.encryptionKey).open(method.billingKeyEncrypted, billingKeyAad(sub.userId));
    return outcomeOf(order, await settlement.charge(toss, order, billingKey, profile.customerKey));
  }

  async function run(subscriptions: ManagedSubscription[], dryRun: boolean, budget?: RenewalRunBudget): Promise<RenewalRunResult> {
    const result: RenewalRunResult = { due: subscriptions.length, charged: 0, failed: 0, unknown: 0, skipped: 0, dryRun, enabled: true };
    if (!config.ok) return { ...result, enabled: false };
    if (dryRun) {
      for (const sub of subscriptions) {
        console.info(`[billing-renewal] dry-run 대상 구독 ${maskForLog(sub.id)} 기간 끝 ${sub.currentPeriodEnd?.toISOString() ?? "없음"}`);
      }
      result.skipped = subscriptions.length;
      return result;
    }
    const toss = tossFactory(config.config);
    for (const [index, sub] of subscriptions.entries()) {
      if (budget && clock().getTime() - budget.startedAt.getTime() + RENEWAL_CHARGE_WORST_MS > budget.budgetMs) {
        // claim 전이라 주문이 없다 — 다음 tick이 다시 고른다(이중 청구 없음).
        const deferred = subscriptions.length - index;
        console.warn(`[billing-renewal] tick 시간 예산(${budget.budgetMs / 1000}초) 초과 — 갱신 ${deferred}건은 다음 tick으로 미룹니다`);
        result.skipped += deferred;
        break;
      }
      let outcome: RenewalOutcome;
      try {
        outcome = await renewOne(config.config, toss, sub);
      } catch (error) {
        // 한 구독의 오류가 나머지를 막지 않게 한다. 주문이 만들어졌다면 대사가 조회로 정리한다(재청구 없음).
        billingAlert("job_failed", { subscriptionId: sub.id, detail: error instanceof Error ? error.message : "unknown" });
        outcome = "unknown";
      }
      result[outcome] += 1;
    }
    return result;
  }

  return {
    switchState,
    async runDue(budget) {
      const state = await switchState();
      if (!state.enabled) return { due: 0, charged: 0, failed: 0, unknown: 0, skipped: 0, dryRun: state.dryRun, enabled: false };
      return run(await ops.listDueRenewals(clock(), RENEWAL_BATCH_LIMIT), state.dryRun, budget);
    },
    async renewSubscription(subscriptionId) {
      const state = await switchState();
      if (!state.enabled || state.dryRun || !config.ok) return "skipped";
      const sub = await ops.getSubscription(subscriptionId);
      if (!sub) return "skipped";
      const result = await run([sub], false);
      if (result.charged > 0) return "charged";
      if (result.failed > 0) return "failed";
      if (result.unknown > 0) return "unknown";
      return "skipped";
    },
  };
}
