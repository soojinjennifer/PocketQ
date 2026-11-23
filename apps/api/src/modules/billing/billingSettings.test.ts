import { describe, expect, it } from "vitest";
import { DEFAULT_BILLING_SETTINGS, trialEndForSignup } from "./billingSettings";
import { kst } from "../../test-support/billingFixtures";

describe("DEFAULT_BILLING_SETTINGS (마이그레이션 초기값과 같다)", () => {
  it("무료 운영 11/02 00:00 ~ 12/30 00:00 KST, 유료 전환 off, 7일/30일, 약관 v1.1 10/29 00:00 KST, Apple off", () => {
    expect(DEFAULT_BILLING_SETTINGS.openPromoStartAt.toISOString()).toBe("2026-11-01T15:00:00.000Z");
    expect(DEFAULT_BILLING_SETTINGS.openPromoEndAt.toISOString()).toBe("2026-12-29T15:00:00.000Z");
    expect(DEFAULT_BILLING_SETTINGS.paidModeEnabled).toBe(false);
    expect(DEFAULT_BILLING_SETTINGS.trialDays).toBe(7);
    expect(DEFAULT_BILLING_SETTINGS.legacyTrialDays).toBe(30);
    expect(DEFAULT_BILLING_SETTINGS.trial7dEffectiveAt.toISOString()).toBe("2026-10-28T15:00:00.000Z");
    expect(DEFAULT_BILLING_SETTINGS.appleIapEnabled).toBe(false);
  });
});

describe("trialEndForSignup (가입 트리거 handle_new_user와 같은 규칙)", () => {
  it.each([
    ["E1", "2026-11-02T10:00", "2026-11-09T10:00", "signup_7d"],
    ["E4", "2026-12-30T15:00", "2027-01-06T15:00", "signup_7d"],
    ["E5", "2026-10-01T00:00", "2026-10-31T00:00", "terms_v1_30d"],
    ["E6", "2026-10-27T12:00", "2026-11-26T12:00", "terms_v1_30d"],
    ["E7a", "2026-10-28T23:59:59", "2026-11-27T23:59:59", "terms_v1_30d"],
    ["E7b", "2026-10-29T00:00", "2026-11-05T00:00", "signup_7d"],
  ] as const)("%s 가입 %s → %s (%s)", (_id, signup, end, source) => {
    const result = trialEndForSignup(kst(signup), DEFAULT_BILLING_SETTINGS);
    expect(result.trialEndsAt.getTime()).toBe(kst(end).getTime());
    expect(result.source).toBe(source);
  });

  it("7일은 달력 일이 아니라 168시간이다", () => {
    const signup = kst("2026-11-02T10:00");
    expect(trialEndForSignup(signup, DEFAULT_BILLING_SETTINGS).trialEndsAt.getTime() - signup.getTime()).toBe(168 * 3_600_000);
  });

  it("약관 시행 1ms 전 가입은 30일", () => {
    const signup = new Date(DEFAULT_BILLING_SETTINGS.trial7dEffectiveAt.getTime() - 1);
    expect(trialEndForSignup(signup, DEFAULT_BILLING_SETTINGS).source).toBe("terms_v1_30d");
  });
});
