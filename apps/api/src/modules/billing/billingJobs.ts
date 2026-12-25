import { randomUUID } from "node:crypto";
import type { AppleTickResult, BillingTickResponse, CreditOpsTickResult, TossDailyReconcileResult } from "shared-types";
import type { BillingOpsRepository } from "../../infrastructure/persistence/billingOpsRepository";
import type { ExpiryService } from "./expiryService";
import { billingAlert, flushBillingAlerts } from "./opsAlert";
import type { ReconcileResult, ReconcileService } from "./reconcileService";
import { BILLING_TICK_LEASE, type RenewalRunResult, type RenewalService } from "./renewalService";
import type { TossWebhookMaintenanceResult } from "./tossWebhookService";

/**
 * 정기 작업 tick 오케스트레이션(계획 §2.1 billingJobs, §3.5): lease 획득 → 대사 → 만료 → 갱신 → lease 해제.
 * 같은 tick이 동시에 두 번 와도 lease(CAS)로 하나만 진행한다. 단계 하나가 실패해도 다음 단계는 진행하고, lease는 항상 푼다(R4).
 * lease TTL이 지나면(프로세스가 죽었으면) 다음 tick이 다시 잡는다.
 */
export const TICK_LEASE_NAME = BILLING_TICK_LEASE;
/** 직전 tick 종료가 이보다 오래면 `tick_gap`(warn) — 스케줄러(Render Cron) 중단 감지(3-2 §5). */
export const TICK_GAP_ALERT_MS = 30 * 60 * 1000;
export const TICK_LEASE_TTL_SECONDS = 600;
/**
 * tick 갱신 시간 예산(3-2a T1-a). 갱신은 `경과 + 청구 1건 최악(승인 65초 + 조회 30초) > 예산`이면 새 청구를 시작하지 않는다.
 * 남은 구독은 claim 전이라 주문이 없고 다음 tick이 다시 고른다.
 */
export const TICK_TIME_BUDGET_MS = 480_000;
/**
 * tick 전체 상한 530초: Render Cron `curl --max-time 540`보다 짧고 lease TTL(600초)보다 70초 짧다. 갱신 뒤 Apple 단계는
 * `min(Apple 예산 120초, 상한 - 경과)`만 쓰고, 남은 시간이 없으면 건너뛴다(다음 tick이 한다).
 */
export const TICK_HARD_LIMIT_MS = 530_000;

/** apple(3A): Apple 알림 재처리 + 일 1회 Apple 대사만. all·reconcile에도 Apple 단계가 들어간다(토스 단계 뒤). */
export type JobScope = "all" | "renewals" | "reconcile" | "apple";

export interface BillingJobs {
  run(scope: JobScope): Promise<BillingTickResponse>;
}

export interface BillingJobsDeps {
  ops: BillingOpsRepository;
  reconcile: ReconcileService;
  expiry: ExpiryService;
  renewal: RenewalService;
  /** 3A Apple 단계. 없거나 Apple 서버 기능이 닫혀 있으면 결과는 null. */
  apple?: { run(options?: { budgetMs?: number }): Promise<AppleTickResult | null> };
  /** 3-2 토스 일일 전체 대조(갱신 뒤·Apple 앞, tick 남은 시간 안). */
  tossDaily?: { run(options?: { budgetMs?: number }): Promise<TossDailyReconcileResult | null> };
  /** 3-2 웹훅 유지(지문 백필 + 백필 대기 웹훅 재처리) — 대사 단계. */
  tossWebhook?: { maintain(): Promise<TossWebhookMaintenanceResult> };
  /** 선불 크레딧 C1: 기한 지난 예약(hold) 반환. 만료 단계 뒤(scope all). 없으면 응답에 키도 넣지 않는다. */
  creditSweep?: { sweep(): Promise<number> };
  /** 결제로 이어지지 않은 보호자 동의 요청의 개인정보 삭제(처리방침 v1.1). 만료 단계 뒤(scope all). */
  guardianPurge?: { purgeUnused(limit: number): Promise<number> };
  /**
   * 선불 크레딧 C2: 충전 주문 정리(confirming·unknown 조회, pending 30분 만료)·충전 환불 재전송·충전 일일 대조. 토스 일일 대조 뒤·Apple 앞
   * (scope all·reconcile). 일반결제 키가 없으면 넣지 않는다(응답에 키도 없음 — Basic tick 응답 불변).
   */
  creditOrders?: { tick(options?: { budgetMs?: number }): Promise<CreditOpsTickResult | null> };
  holder?: () => string;
  /** tick 시작 시각·예산 계산용 시계. */
  clock?: () => Date;
}

/** tick 1회에 지우는 보호자 동의 요청 수. 남은 것은 다음 tick이 지운다. */
export const GUARDIAN_PURGE_LIMIT = 200;

/** 충전 주문 단계 예산 상한. */
export const CREDIT_ORDERS_STEP_BUDGET_MS = 60_000;

export function createBillingJobs({ ops, reconcile, expiry, renewal, apple, tossDaily, tossWebhook, creditSweep, guardianPurge, creditOrders, holder = () => randomUUID(), clock = () => new Date() }: BillingJobsDeps): BillingJobs {
  async function step<T>(name: string, fn: () => Promise<T>): Promise<T | null> {
    try {
      return await fn();
    } catch (error) {
      billingAlert("job_failed", { detail: `${name}: ${error instanceof Error ? error.message : "unknown"}` });
      return null;
    }
  }

  return {
    async run(scope) {
      const me = holder();
      const startedAt = clock();
      // tick_gap: 직전 tick 종료가 30분 넘게 전이면 스케줄러가 멈췄던 것이다(조회 실패는 무시).
      let previous: Awaited<ReturnType<BillingOpsRepository["getLease"]>> = null;
      try {
        previous = await ops.getLease(TICK_LEASE_NAME);
      } catch {
        previous = null;
      }
      const acquired = await ops.tryAcquireLease(TICK_LEASE_NAME, me, TICK_LEASE_TTL_SECONDS);
      if (!acquired) return { ran: false, leaseHeld: true, reconcile: null, expired: null, renewals: null, apple: null, tossDaily: null };
      if (previous?.lastFinishedAt && startedAt.getTime() - previous.lastFinishedAt.getTime() > TICK_GAP_ALERT_MS) {
        billingAlert("tick_gap", { detail: `직전 tick 종료 ${Math.round((startedAt.getTime() - previous.lastFinishedAt.getTime()) / 60_000)}분 전` });
      }
      let reconcileResult: ReconcileResult | null = null;
      let expired: number | null = null;
      let renewals: RenewalRunResult | null = null;
      let appleResult: AppleTickResult | null = null;
      let dailyResult: TossDailyReconcileResult | null = null;
      let creditHoldsReleased: number | null = null;
      let creditOrdersResult: CreditOpsTickResult | null = null;
      const remaining = () => TICK_HARD_LIMIT_MS - (clock().getTime() - startedAt.getTime());
      try {
        if (scope === "all" || scope === "reconcile") {
          reconcileResult = await step("reconcile", () => reconcile.run());
          if (tossWebhook) await step("toss_webhook", () => tossWebhook.maintain());
        }
        if (scope === "all") expired = await step("expiry", () => expiry.sweep());
        // 선불 크레딧: 기한 지난 예약 반환(토스·Apple과 무관, 실패해도 다음 단계 진행).
        if (creditSweep && scope === "all") creditHoldsReleased = await step("credit_sweep", () => creditSweep.sweep());
        if (guardianPurge && scope === "all") await step("guardian_purge", () => guardianPurge.purgeUnused(GUARDIAN_PURGE_LIMIT));
        if (scope === "all" || scope === "renewals") {
          renewals = await step("renewals", () => renewal.runDue({ startedAt, budgetMs: TICK_TIME_BUDGET_MS }));
          await step("renewal_overdue", () => renewal.alertOverdue());
        }
        // 토스 일일 전체 대조: 갱신 뒤, Apple 앞. tick 상한(530초)에서 남은 시간만 쓴다(없으면 건너뜀 — 다음 tick).
        if (tossDaily && (scope === "all" || scope === "reconcile")) {
          const budgetMs = remaining();
          if (budgetMs > 0) dailyResult = await step("toss_daily", () => tossDaily.run({ budgetMs }));
          else console.warn(`[billing-tick] tick 상한(${TICK_HARD_LIMIT_MS / 1000}초) 도달 — 토스 일일 대조는 다음 tick으로 미룹니다`);
        }
        // 선불 크레딧 충전 주문(C2): 토스 일반결제 조회만 한다(청구 없음). 남은 시간이 없으면 다음 tick.
        if (creditOrders && (scope === "all" || scope === "reconcile")) {
          const budgetMs = Math.min(CREDIT_ORDERS_STEP_BUDGET_MS, remaining());
          if (budgetMs > 0) creditOrdersResult = await step("credit_orders", () => creditOrders.tick({ budgetMs }));
        }
        // Apple 단계는 토스 단계 뒤에 격리해서 돈다 — Apple 예외가 토스 대사·만료·갱신에 영향을 주지 않는다.
        if (apple && (scope === "all" || scope === "reconcile" || scope === "apple")) {
          const remainingMs = remaining();
          if (remainingMs > 0) {
            appleResult = await step("apple", () => apple.run({ budgetMs: remainingMs }));
          } else {
            console.warn(`[billing-tick] tick 상한(${TICK_HARD_LIMIT_MS / 1000}초) 도달 — Apple 단계는 다음 tick으로 미룹니다`);
          }
        }
      } finally {
        try {
          await ops.releaseLease(TICK_LEASE_NAME, me, {
            scope,
            reconcile: reconcileResult,
            expired,
            renewals,
            apple: appleResult,
            tossDaily: dailyResult,
          });
        } catch (error) {
          billingAlert("job_failed", { detail: `lease 해제 실패(TTL ${TICK_LEASE_TTL_SECONDS}초 뒤 자동 해제): ${error instanceof Error ? error.message : "unknown"}` });
        }
      }
      // 억제·집계 중이던 알림 중 간격이 지난 것을 요약 줄(repeat)로 낸다(3-2 §5).
      flushBillingAlerts();
      return {
        ran: true,
        leaseHeld: false,
        reconcile: reconcileResult,
        expired,
        renewals,
        apple: appleResult,
        tossDaily: dailyResult,
        ...(creditSweep ? { creditHoldsReleased } : {}),
        ...(creditOrders ? { creditOrders: creditOrdersResult } : {}),
      };
    },
  };
}
