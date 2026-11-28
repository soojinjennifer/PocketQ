import { randomUUID } from "node:crypto";
import type { AppleTickResult, BillingTickResponse } from "shared-types";
import type { BillingOpsRepository } from "../../infrastructure/persistence/billingOpsRepository";
import type { ExpiryService } from "./expiryService";
import { billingAlert } from "./opsAlert";
import type { ReconcileResult, ReconcileService } from "./reconcileService";
import type { RenewalRunResult, RenewalService } from "./renewalService";

/**
 * 정기 작업 tick 오케스트레이션(계획 §2.1 billingJobs, §3.5): lease 획득 → 대사 → 만료 → 갱신 → lease 해제.
 * 같은 tick이 동시에 두 번 와도 lease(CAS)로 하나만 진행한다. 단계 하나가 실패해도 다음 단계는 진행하고, lease는 항상 푼다(R4).
 * lease TTL이 지나면(프로세스가 죽었으면) 다음 tick이 다시 잡는다.
 */
export const TICK_LEASE_NAME = "billing_tick";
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
  holder?: () => string;
  /** tick 시작 시각·예산 계산용 시계. */
  clock?: () => Date;
}

export function createBillingJobs({ ops, reconcile, expiry, renewal, apple, holder = () => randomUUID(), clock = () => new Date() }: BillingJobsDeps): BillingJobs {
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
      const acquired = await ops.tryAcquireLease(TICK_LEASE_NAME, me, TICK_LEASE_TTL_SECONDS);
      if (!acquired) return { ran: false, leaseHeld: true, reconcile: null, expired: null, renewals: null, apple: null };
      let reconcileResult: ReconcileResult | null = null;
      let expired: number | null = null;
      let renewals: RenewalRunResult | null = null;
      let appleResult: AppleTickResult | null = null;
      try {
        if (scope === "all" || scope === "reconcile") reconcileResult = await step("reconcile", () => reconcile.run());
        if (scope === "all") expired = await step("expiry", () => expiry.sweep());
        if (scope === "all" || scope === "renewals") renewals = await step("renewals", () => renewal.runDue({ startedAt, budgetMs: TICK_TIME_BUDGET_MS }));
        // Apple 단계는 토스 단계 뒤에 격리해서 돈다 — Apple 예외가 토스 대사·만료·갱신에 영향을 주지 않는다.
        if (apple && (scope === "all" || scope === "reconcile" || scope === "apple")) {
          const remainingMs = TICK_HARD_LIMIT_MS - (clock().getTime() - startedAt.getTime());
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
          });
        } catch (error) {
          billingAlert("job_failed", { detail: `lease 해제 실패(TTL ${TICK_LEASE_TTL_SECONDS}초 뒤 자동 해제): ${error instanceof Error ? error.message : "unknown"}` });
        }
      }
      return { ran: true, leaseHeld: false, reconcile: reconcileResult, expired, renewals, apple: appleResult };
    },
  };
}
