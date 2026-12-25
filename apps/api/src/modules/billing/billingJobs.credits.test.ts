/**
 * 선불 크레딧 C1 — 10분 tick의 기한 지난 예약 반환 단계.
 */
import { describe, expect, it, vi } from "vitest";
import type { BillingOpsRepository } from "../../infrastructure/persistence/billingOpsRepository";
import { createBillingJobs, GUARDIAN_PURGE_LIMIT, type JobScope } from "./billingJobs";
import type { ExpiryService } from "./expiryService";
import type { ReconcileService } from "./reconcileService";
import type { RenewalService } from "./renewalService";

function setup(creditSweep?: { sweep(): Promise<number> }, guardianPurge?: { purgeUnused(limit: number): Promise<number> }) {
  const order: string[] = [];
  const ops = {
    tryAcquireLease: vi.fn(() => Promise.resolve(true)),
    releaseLease: vi.fn(() => Promise.resolve()),
    getLease: vi.fn(() => Promise.resolve(null)),
  } as unknown as BillingOpsRepository;
  const reconcile = { run: vi.fn(() => Promise.resolve({ checked: 0, fixed: 0 })) } as unknown as ReconcileService;
  const expiry = {
    sweep: vi.fn(() => {
      order.push("expiry");
      return Promise.resolve(0);
    }),
  } as unknown as ExpiryService;
  const renewal = {
    runDue: vi.fn(() => {
      order.push("renewals");
      return Promise.resolve({ due: 0, charged: 0, failed: 0, unknown: 0, skipped: 0, dryRun: false, enabled: true });
    }),
    alertOverdue: vi.fn(() => Promise.resolve(0)),
  } as unknown as RenewalService;
  const wrapped = creditSweep
    ? {
        sweep: () => {
          order.push("credit_sweep");
          return creditSweep.sweep();
        },
      }
    : undefined;
  const jobs = createBillingJobs({ ops, reconcile, expiry, renewal, ...(wrapped ? { creditSweep: wrapped } : {}), ...(guardianPurge ? { guardianPurge } : {}), holder: () => "h" });
  return { jobs, order };
}

describe("billingJobs — credit_sweep", () => {
  it("scope all: 만료 뒤·갱신 앞에 돌고 반환 건수를 싣는다", async () => {
    const { jobs, order } = setup({ sweep: () => Promise.resolve(3) });
    const result = await jobs.run("all");
    expect(order).toEqual(["expiry", "credit_sweep", "renewals"]);
    expect(result.creditHoldsReleased).toBe(3);
  });

  it.each<JobScope>(["renewals", "reconcile", "apple"])("scope %s에서는 돌지 않는다", async (scope) => {
    const sweep = vi.fn(() => Promise.resolve(1));
    const { jobs } = setup({ sweep });
    const result = await jobs.run(scope);
    expect(sweep).not.toHaveBeenCalled();
    expect(result.creditHoldsReleased).toBeNull();
  });

  it("실패해도 다음 단계는 진행하고 결과는 null", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { jobs, order } = setup({ sweep: () => Promise.reject(new Error("db down")) });
    const result = await jobs.run("all");
    expect(order).toContain("renewals");
    expect(result.creditHoldsReleased).toBeNull();
    vi.restoreAllMocks();
  });

  it("보호자 정보 삭제 단계는 scope all에서만 돌고, 실패해도 갱신은 진행한다", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const purgeUnused = vi.fn(() => Promise.reject(new Error("db down")));
    const { jobs, order } = setup(undefined, { purgeUnused });
    await jobs.run("reconcile");
    expect(purgeUnused).not.toHaveBeenCalled();
    await jobs.run("all");
    expect(purgeUnused).toHaveBeenCalledWith(GUARDIAN_PURGE_LIMIT);
    expect(order).toContain("renewals");
    vi.restoreAllMocks();
  });

  it("단계가 없으면 응답에 키를 넣지 않는다(기존 응답 모양)", async () => {
    const { jobs } = setup();
    const result = await jobs.run("all");
    expect(result).not.toHaveProperty("creditHoldsReleased");
  });
});
