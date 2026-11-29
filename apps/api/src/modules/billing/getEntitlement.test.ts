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
    getLastPaidSubscription: vi.fn(() => Promise.resolve(null)),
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

  it("V-5: 체험·무료 운영·Basic이면 마지막 유료 구독을 조회하지 않는다", async () => {
    const trial = repo({ getTrialEndsAt: vi.fn(() => Promise.resolve(kst("2027-01-03T15:00"))) });
    await createEntitlementService({ repo: trial, clock: () => kst("2026-12-30T12:00") }).getEntitlement(USER);
    expect(trial.getLastPaidSubscription).not.toHaveBeenCalled();

    const promo = repo({ getSettings: vi.fn(() => Promise.resolve(DEFAULT_BILLING_SETTINGS)) });
    await createEntitlementService({ repo: promo, clock: () => kst("2027-03-01T00:00") }).getEntitlement(USER);
    await createEntitlementService({ repo: promo, clock: () => kst("2027-03-01T00:00") }).checkAiAccess(USER);
    expect(promo.getLastPaidSubscription).not.toHaveBeenCalled();

    const basic = repo({
      getTrialEndsAt: vi.fn(() => Promise.resolve(kst("2026-10-31T00:00"))),
      getOpenSubscriptions: vi.fn(() =>
        Promise.resolve([{ provider: "toss" as const, status: "active" as const, currentPeriodEnd: kst("2027-01-30T00:00") }]),
      ),
    });
    const result = await createEntitlementService({ repo: basic, clock: () => kst("2027-01-10T00:00") }).getEntitlement(USER);
    expect(result.expiredReason).toBeNull();
    expect(basic.getLastPaidSubscription).not.toHaveBeenCalled();
  });

  it("V-5: expired면 1회 조회해 사유·문구를 정한다", async () => {
    const r = repo({
      getTrialEndsAt: vi.fn(() => Promise.resolve(kst("2026-10-31T00:00"))),
      getLastPaidSubscription: vi.fn(() =>
        Promise.resolve({
          provider: "toss" as const,
          status: "expired" as const,
          currentPeriodStart: kst("2026-12-01T00:00"),
          currentPeriodEnd: kst("2027-01-01T00:00"),
          cancelSource: "card_deleted",
          lastRenewalFailedAt: null,
          refundedAt: null,
          appleAutoRenew: null,
        }),
      ),
    });
    const service = createEntitlementService({ repo: r, clock: () => kst("2027-01-10T00:00") });
    const result = await service.getEntitlement(USER);
    expect(result.expiredReason).toBe("canceled");
    expect(result.notice).toEqual({ kind: "expired", message: "Basic 구독 기간이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요." });
    expect(r.getLastPaidSubscription).toHaveBeenCalledTimes(1);
    expect(await service.checkAiAccess(USER)).toEqual({
      allowed: false,
      reason: "canceled",
      message: "Basic 구독 기간이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요.",
    });
  });

  it("V-5: 사유 조회 실패 → 차단 유지 + ended + console.error", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const r = repo({
      getTrialEndsAt: vi.fn(() => Promise.resolve(kst("2026-10-31T00:00"))),
      getLastPaidSubscription: vi.fn(() => Promise.reject(new Error("db down"))),
    });
    const service = createEntitlementService({ repo: r, clock: () => kst("2027-01-10T00:00") });
    const result = await service.getEntitlement(USER);
    expect(result.decision.canUseAi).toBe(false);
    expect(result.expiredReason).toBe("ended");
    expect(await service.canUseAi(USER)).toBe(false);
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});
