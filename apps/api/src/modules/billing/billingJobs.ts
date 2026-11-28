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
  apple?: { run(): Promise<AppleTickResult | null> };
  holder?: () => string;
}

export function createBillingJobs({ ops, reconcile, expiry, renewal, apple, holder = () => randomUUID() }: BillingJobsDeps): BillingJobs {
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
      const acquired = await ops.tryAcquireLease(TICK_LEASE_NAME, me, TICK_LEASE_TTL_SECONDS);
      if (!acquired) return { ran: false, leaseHeld: true, reconcile: null, expired: null, renewals: null, apple: null };
      let reconcileResult: ReconcileResult | null = null;
      let expired: number | null = null;
      let renewals: RenewalRunResult | null = null;
      let appleResult: AppleTickResult | null = null;
      try {
        if (scope === "all" || scope === "reconcile") reconcileResult = await step("reconcile", () => reconcile.run());
        if (scope === "all") expired = await step("expiry", () => expiry.sweep());
        if (scope === "all" || scope === "renewals") renewals = await step("renewals", () => renewal.runDue());
        // Apple 단계는 토스 단계 뒤에 격리해서 돈다 — Apple 예외가 토스 대사·만료·갱신에 영향을 주지 않는다.
        if (apple && (scope === "all" || scope === "reconcile" || scope === "apple")) appleResult = await step("apple", () => apple.run());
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
