/**
 * 선불 크레딧 C1 — 순수 판정 표(basic_active > open_promo > trial > credit > expired)와 credits_exhausted 사유.
 */
import { describe, expect, it } from "vitest";
import type { EntitlementState } from "shared-types";
import { kst, PAID_SETTINGS } from "../../test-support/billingFixtures";
import { DEFAULT_BILLING_SETTINGS } from "./billingSettings";
import {
  type LastPaidSubscriptionSnapshot,
  buildBillingNotice,
  decideEntitlement,
  decideExpiredReason,
  EXPIRED_MESSAGES,
  type CreditSnapshot,
  type SubscriptionSnapshot,
} from "./entitlement";

const NOW = kst("2027-01-10T12:00");
const ACTIVE_BASIC: SubscriptionSnapshot = { provider: "toss", status: "active", currentPeriodEnd: kst("2027-02-01T00:00") };
const TRIAL_ACTIVE = kst("2027-01-12T00:00");
const TRIAL_ENDED = kst("2026-10-31T00:00");
const PROMO_ON = { ...PAID_SETTINGS, openPromoStartAt: kst("2027-01-01T00:00"), openPromoEndAt: kst("2027-01-31T00:00") };
const ENOUGH: CreditSnapshot = { balance: 10, creditsPerProblem: 10 };
const SHORT: CreditSnapshot = { balance: 9, creditsPerProblem: 10 };
const ZERO: CreditSnapshot = { balance: 0, creditsPerProblem: 10 };

type Row = [string, { basic: boolean; promo: boolean; trial: boolean; credit: CreditSnapshot | null }, EntitlementState];

const TABLE: Row[] = [
  ["Basic이 모든 것보다 앞선다(크레딧 충분)", { basic: true, promo: true, trial: true, credit: ENOUGH }, "basic_active"],
  ["Basic + 크레딧 충분 → basic_active(차감 없음)", { basic: true, promo: false, trial: false, credit: ENOUGH }, "basic_active"],
  ["무료 운영 + 크레딧 충분 → open_promo", { basic: false, promo: true, trial: false, credit: ENOUGH }, "open_promo"],
  ["체험 + 크레딧 충분 → trial", { basic: false, promo: false, trial: true, credit: ENOUGH }, "trial"],
  ["크레딧 = 문제당 차감액 → credit", { basic: false, promo: false, trial: false, credit: ENOUGH }, "credit"],
  ["크레딧 < 문제당 차감액 → expired", { basic: false, promo: false, trial: false, credit: SHORT }, "expired"],
  ["크레딧 0 → expired", { basic: false, promo: false, trial: false, credit: ZERO }, "expired"],
  ["크레딧 스위치 off(credit 없음) → expired(기존)", { basic: false, promo: false, trial: false, credit: null }, "expired"],
  ["체험 + 크레딧 없음 → trial(기존)", { basic: false, promo: false, trial: true, credit: null }, "trial"],
];

describe("decideEntitlement — credit 우선순위", () => {
  it.each(TABLE)("%s", (_label, input, expected) => {
    const decision = decideEntitlement({
      now: NOW,
      settings: input.promo ? PROMO_ON : PAID_SETTINGS,
      trialEndsAt: input.trial ? TRIAL_ACTIVE : TRIAL_ENDED,
      subscriptions: input.basic ? [ACTIVE_BASIC] : [],
      credit: input.credit,
    });
    expect(decision.state).toBe(expected);
    expect(decision.canUseAi).toBe(expected !== "expired");
  });

  it("credit을 생략하면 기존 판정과 같다(스위치 off = 기존 동작)", () => {
    for (const settings of [PAID_SETTINGS, DEFAULT_BILLING_SETTINGS]) {
      const base = { now: NOW, settings, trialEndsAt: TRIAL_ENDED, subscriptions: [] };
      expect(decideEntitlement(base)).toEqual(decideEntitlement({ ...base, credit: null }));
    }
  });
});

/** 무료 이용 종료(10/31) 뒤의 유료 구독(12/1~1/1). */
function last(overrides: Partial<LastPaidSubscriptionSnapshot>): LastPaidSubscriptionSnapshot {
  return {
    provider: "toss",
    status: "expired",
    currentPeriodStart: kst("2026-12-01T00:00"),
    currentPeriodEnd: kst("2027-01-01T00:00"),
    cancelSource: null,
    lastRenewalFailedAt: null,
    refundedAt: null,
    appleAutoRenew: null,
    ...overrides,
  };
}

describe("decideExpiredReason — 우선순위(Q35): 결제 실패 > credits_exhausted > 그 밖의 구독 사유", () => {
  const cases: [string, LastPaidSubscriptionSnapshot | null, string][] = [
    ["결제 이력 없음", null, "credits_exhausted"],
    ["토스 past_due", last({ status: "past_due" }), "payment_failed"],
    ["토스 이번 기간 갱신 실패", last({ lastRenewalFailedAt: kst("2027-01-01T03:00") }), "payment_failed"],
    ["Apple 결제 실패로 만료(자동 갱신 켬)", last({ provider: "apple", appleAutoRenew: true }), "payment_failed"],
    ["Apple past_due", last({ provider: "apple", status: "past_due", appleAutoRenew: true }), "payment_failed"],
    ["해지 후 종료", last({ cancelSource: "user" }), "credits_exhausted"],
    ["Apple 자동 갱신 끔", last({ provider: "apple", appleAutoRenew: false }), "credits_exhausted"],
    ["정상 종료", last({}), "credits_exhausted"],
    ["환불", last({ status: "refunded", refundedAt: kst("2026-12-31T00:00") }), "credits_exhausted"],
  ];
  it.each(cases)("%s → %s", (_label, lastPaid, expected) => {
    expect(decideExpiredReason({ freeAccessEnd: TRIAL_ENDED, last: lastPaid, creditsExhausted: true })).toBe(expected);
  });

  it("크레딧 계정이 있고 부족 + 환불 이력 → credits_exhausted(환불은 결제 실패가 아님)", () => {
    expect(
      decideExpiredReason({
        freeAccessEnd: TRIAL_ENDED,
        last: {
          provider: "toss",
          status: "refunded",
          currentPeriodStart: kst("2026-12-01T00:00"),
          currentPeriodEnd: kst("2027-01-01T00:00"),
          cancelSource: null,
          lastRenewalFailedAt: null,
          refundedAt: kst("2026-12-31T00:00"),
          appleAutoRenew: null,
        },
        creditsExhausted: true,
      }),
    ).toBe("credits_exhausted");
  });

  it("creditsExhausted가 없으면 기존 사유", () => {
    expect(decideExpiredReason({ freeAccessEnd: TRIAL_ENDED, last: null })).toBe("trial_ended");
    expect(decideExpiredReason({ freeAccessEnd: TRIAL_ENDED, last: null, creditsExhausted: false })).toBe("trial_ended");
  });

  it("credits_exhausted 문구가 있다", () => {
    expect(EXPIRED_MESSAGES.credits_exhausted).toMatch(/크레딧/);
  });
});

describe("buildBillingNotice — credit", () => {
  it("credit 상태는 안내 배너가 없다", () => {
    const decision = decideEntitlement({ now: NOW, settings: PAID_SETTINGS, trialEndsAt: TRIAL_ENDED, subscriptions: [], credit: ENOUGH });
    expect(buildBillingNotice({ now: NOW, settings: PAID_SETTINGS, decision, trialEndsAt: TRIAL_ENDED })).toBeNull();
  });
});
