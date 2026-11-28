import { describe, expect, it, vi } from "vitest";
import type { BillingOpsRepository } from "../../infrastructure/persistence/billingOpsRepository";
import { createBillingJobs, TICK_HARD_LIMIT_MS, TICK_LEASE_TTL_SECONDS, TICK_TIME_BUDGET_MS } from "./billingJobs";
import type { ExpiryService } from "./expiryService";
import type { ReconcileService } from "./reconcileService";
import type { RenewalRunBudget, RenewalService } from "./renewalService";

/** tick 시간 상한(결제 3-2a T1-a): 갱신 예산 + Apple 단계가 lease TTL 안에 끝난다. 저장소·서비스는 가짜. */
function setup(stepMs: { reconcile: number; renewals: number; daily?: number }) {
  let now = new Date("2027-02-15T03:00:00+09:00").getTime();
  const clock = () => new Date(now);
  const ops = {
    tryAcquireLease: vi.fn(() => Promise.resolve(true)),
    releaseLease: vi.fn(() => Promise.resolve()),
    getLease: vi.fn(() => Promise.resolve(null)),
  } as unknown as BillingOpsRepository;
  const reconcile = {
    run: vi.fn(() => {
      now += stepMs.reconcile;
      return Promise.resolve({ checked: 0, fixed: 0 });
    }),
  } as unknown as ReconcileService;
  const expiry = { sweep: vi.fn(() => Promise.resolve(0)) } as unknown as ExpiryService;
  const budgets: (RenewalRunBudget | undefined)[] = [];
  const renewal = {
    runDue: vi.fn((budget?: RenewalRunBudget) => {
      budgets.push(budget);
      now += stepMs.renewals;
      return Promise.resolve({ due: 0, charged: 0, failed: 0, unknown: 0, skipped: 0, dryRun: false, enabled: true });
    }),
    alertOverdue: vi.fn(() => Promise.resolve(0)),
  } as unknown as RenewalService;
  const order: string[] = [];
  const appleRun = vi.fn((_options?: { budgetMs?: number }) => {
    order.push("apple");
    return Promise.resolve(null);
  });
  const dailyRun = vi.fn((_options?: { budgetMs?: number }) => {
    order.push("toss_daily");
    now += stepMs.daily ?? 0;
    return Promise.resolve(null);
  });
  const jobs = createBillingJobs({ ops, reconcile, expiry, renewal, apple: { run: appleRun }, tossDaily: { run: dailyRun }, clock, holder: () => "h" });
  return { jobs, appleRun, dailyRun, budgets, order };
}

describe("billingJobs tick 시간 상한", () => {
  it("상수: 갱신 예산 480초 < 전체 상한 530초 < Cron 540초 < lease 600초", () => {
    expect(TICK_TIME_BUDGET_MS).toBe(480_000);
    expect(TICK_HARD_LIMIT_MS).toBe(530_000);
    expect(TICK_HARD_LIMIT_MS).toBeLessThan(540_000);
    expect(TICK_HARD_LIMIT_MS).toBeLessThan(TICK_LEASE_TTL_SECONDS * 1000);
  });

  it("갱신에 tick 시작 시각과 480초 예산을 넘기고, Apple 단계에는 남은 시간만 준다", async () => {
    const { jobs, appleRun, budgets } = setup({ reconcile: 60_000, renewals: 420_000 });
    await jobs.run("all");
    expect(budgets[0]?.budgetMs).toBe(480_000);
    expect(budgets[0]?.startedAt.toISOString()).toBe(new Date("2027-02-15T03:00:00+09:00").toISOString());
    expect(appleRun).toHaveBeenCalledWith({ budgetMs: 530_000 - 480_000 });
  });

  it("상한을 이미 썼으면 Apple 단계를 건너뛰고 lease는 푼다", async () => {
    const { jobs, appleRun } = setup({ reconcile: 100_000, renewals: 430_000 });
    const result = await jobs.run("all");
    expect(appleRun).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ran: true, apple: null });
  });

  it("3-2 toss_daily: 갱신 뒤·Apple 앞, tick 상한에서 남은 시간만 받고 Apple은 그 뒤 남은 시간", async () => {
    const { jobs, appleRun, dailyRun, order } = setup({ reconcile: 60_000, renewals: 300_000, daily: 100_000 });
    await jobs.run("all");
    expect(order).toEqual(["toss_daily", "apple"]);
    expect(dailyRun).toHaveBeenCalledWith({ budgetMs: 530_000 - 360_000 });
    expect(appleRun).toHaveBeenCalledWith({ budgetMs: 530_000 - 460_000 });
  });

  it("3-2 toss_daily: 상한을 다 썼으면 건너뛴다(다음 tick), renewals 범위에서는 돌지 않는다", async () => {
    const spent = setup({ reconcile: 100_000, renewals: 430_000 });
    expect(await spent.jobs.run("all")).toMatchObject({ ran: true, tossDaily: null });
    expect(spent.dailyRun).not.toHaveBeenCalled();
    const renewalsOnly = setup({ reconcile: 0, renewals: 0 });
    await renewalsOnly.jobs.run("renewals");
    expect(renewalsOnly.dailyRun).not.toHaveBeenCalled();
    const reconcileOnly = setup({ reconcile: 0, renewals: 0 });
    await reconcileOnly.jobs.run("reconcile");
    expect(reconcileOnly.dailyRun).toHaveBeenCalledWith({ budgetMs: 530_000 });
  });
});
