import { randomUUID } from "node:crypto";
import type { BillingTickResponse } from "shared-types";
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

export type JobScope = "all" | "renewals" | "reconcile";

export interface BillingJobs {
  run(scope: JobScope): Promise<BillingTickResponse>;
}

export interface BillingJobsDeps {
  ops: BillingOpsRepository;
  reconcile: ReconcileService;
  expiry: ExpiryService;
  renewal: RenewalService;
  holder?: () => string;
}

export function createBillingJobs({ ops, reconcile, expiry, renewal, holder = () => randomUUID() }: BillingJobsDeps): BillingJobs {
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
      if (!acquired) return { ran: false, leaseHeld: true, reconcile: null, expired: null, renewals: null };
      let reconcileResult: ReconcileResult | null = null;
      let expired: number | null = null;
      let renewals: RenewalRunResult | null = null;
      try {
        if (scope === "all" || scope === "reconcile") reconcileResult = await step("reconcile", () => reconcile.run());
        if (scope === "all") expired = await step("expiry", () => expiry.sweep());
        if (scope === "all" || scope === "renewals") renewals = await step("renewals", () => renewal.runDue());
      } finally {
        try {
          await ops.releaseLease(TICK_LEASE_NAME, me, {
            scope,
            reconcile: reconcileResult,
            expired,
            renewals,
          });
        } catch (error) {
          billingAlert("job_failed", { detail: `lease 해제 실패(TTL ${TICK_LEASE_TTL_SECONDS}초 뒤 자동 해제): ${error instanceof Error ? error.message : "unknown"}` });
        }
      }
      return { ran: true, leaseHeld: false, reconcile: reconcileResult, expired, renewals };
    },
  };
}
