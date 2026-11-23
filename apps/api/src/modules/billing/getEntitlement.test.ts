import { describe, expect, it, vi } from "vitest";
import type { BillingRepository } from "../../infrastructure/persistence/billingRepository";
import { kst, PAID_SETTINGS } from "../../test-support/billingFixtures";
import { DEFAULT_BILLING_SETTINGS } from "./billingSettings";
import { createEntitlementService, TrialUnknownError } from "./getEntitlement";

function repo(overrides: Partial<BillingRepository> = {}): BillingRepository {
  return {
    getSettings: vi.fn(() => Promise.resolve(PAID_SETTINGS)),
    getTrialEndsAt: vi.fn(() => Promise.resolve(null)),
    getOpenSubscriptions: vi.fn(() => Promise.resolve([])),
    ...overrides,
  };
}

const USER = { id: "user-1", createdAt: kst("2026-12-24T15:00").toISOString() };

describe("createEntitlementService", () => {
  it("profiles 행이 있으면 그 값을 쓴다", async () => {
    const r = repo({ getTrialEndsAt: vi.fn(() => Promise.resolve(kst("2027-01-03T15:00"))) });
    const service = createEntitlementService({ repo: r, clock: () => kst("2026-12-30T12:00") });
    const result = await service.getEntitlement(USER);
    expect(result.decision.state).toBe("trial");
    expect(result.notice?.message).toBe("무료 체험이 4일 남았어요");
  });

  it("profiles 행이 없으면 가입 시각으로 계산한다(가입 트리거와 같은 규칙)", async () => {
    const service = createEntitlementService({ repo: repo(), clock: () => kst("2026-12-30T09:00") });
    const result = await service.getEntitlement(USER);
    expect(result.trialEndsAt?.getTime()).toBe(kst("2026-12-31T15:00").getTime());
    expect(result.notice?.message).toBe("무료 체험이 내일 15:00에 끝나요");
  });

  it("행도 가입 시각도 없으면 TrialUnknownError", async () => {
    const service = createEntitlementService({ repo: repo(), clock: () => kst("2027-01-10T00:00") });
    await expect(service.getEntitlement({ id: "user-1" })).rejects.toBeInstanceOf(TrialUnknownError);
  });

  it("canUseAi: 무료 운영 중이면 사용자 행을 읽지 않는다", async () => {
    const r = repo({ getSettings: vi.fn(() => Promise.resolve(DEFAULT_BILLING_SETTINGS)) });
    const service = createEntitlementService({ repo: r, clock: () => kst("2027-03-01T00:00") });
    expect(await service.canUseAi({ id: "user-1" })).toBe(true);
    expect(r.getTrialEndsAt).not.toHaveBeenCalled();
    expect(r.getOpenSubscriptions).not.toHaveBeenCalled();
  });

  it("canUseAi: 무료 운영 밖이면 getEntitlement와 같은 결과", async () => {
    const r = repo({ getTrialEndsAt: vi.fn(() => Promise.resolve(kst("2026-10-31T00:00"))) });
    const service = createEntitlementService({ repo: r, clock: () => kst("2026-12-30T00:00") });
    expect(await service.canUseAi(USER)).toBe(false);
    expect((await service.getEntitlement(USER)).decision.canUseAi).toBe(false);
  });

  it("canUseAi: Apple 구독이 있으면 허용", async () => {
    const r = repo({
      getTrialEndsAt: vi.fn(() => Promise.resolve(kst("2026-10-31T00:00"))),
      getOpenSubscriptions: vi.fn(() =>
        Promise.resolve([{ provider: "apple" as const, status: "active" as const, currentPeriodEnd: kst("2027-01-30T00:00") }]),
      ),
    });
    const service = createEntitlementService({ repo: r, clock: () => kst("2027-01-10T00:00") });
    expect(await service.canUseAi(USER)).toBe(true);
  });
});
