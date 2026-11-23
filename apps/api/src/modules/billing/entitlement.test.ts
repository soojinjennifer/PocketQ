import { describe, expect, it } from "vitest";
import { kst, PAID_SETTINGS } from "../../test-support/billingFixtures";
import { DEFAULT_BILLING_SETTINGS, trialEndForSignup, type BillingSettings } from "./billingSettings";
import {
  buildBillingNotice,
  computeFreeAccessEnd,
  decideEntitlement,
  EXPIRED_NOTICE_MESSAGE,
  type SubscriptionSnapshot,
} from "./entitlement";

const PROMO_END = kst("2026-12-30T00:00");

function trialEnd(signup: string, settings: BillingSettings = PAID_SETTINGS): Date {
  return trialEndForSignup(kst(signup), settings).trialEndsAt;
}

function decide(now: Date, trialEndsAt: Date | null, subscriptions: SubscriptionSnapshot[] = [], settings = PAID_SETTINGS) {
  return decideEntitlement({ now, settings, trialEndsAt, subscriptions });
}

function notice(signup: string, now: string, settings = PAID_SETTINGS) {
  const trialEndsAt = trialEnd(signup, settings);
  const decision = decide(kst(now), trialEndsAt, [], settings);
  return { decision, notice: buildBillingNotice({ now: kst(now), settings, decision, trialEndsAt }) };
}

describe("free_access_end = max(체험 종료, 무료 운영 종료) — L1 §3.2 E1~E7b", () => {
  it.each([
    ["E1", "2026-11-02T10:00", "2026-12-30T00:00"],
    ["E2", "2026-12-24T15:00", "2026-12-31T15:00"],
    ["E3", "2026-12-27T15:00", "2027-01-03T15:00"],
    ["E4", "2026-12-30T15:00", "2027-01-06T15:00"],
    ["E5", "2026-10-01T00:00", "2026-12-30T00:00"],
    ["E6", "2026-10-27T12:00", "2026-12-30T00:00"],
    ["E7a", "2026-10-28T23:59:59", "2026-12-30T00:00"],
    ["E7b", "2026-10-29T00:00", "2026-12-30T00:00"],
  ] as const)("%s 가입 %s → %s", (_id, signup, expected) => {
    expect(computeFreeAccessEnd(trialEnd(signup), PAID_SETTINGS)?.getTime()).toBe(kst(expected).getTime());
  });

  it("체험 종료를 모르면 null", () => {
    expect(computeFreeAccessEnd(null, PAID_SETTINGS)).toBeNull();
  });
});

describe("decideEntitlement — L1 §3.4 우선순위", () => {
  const expiredTrial = trialEnd("2026-10-01T00:00");
  const now = kst("2027-01-10T12:00");
  const periodEnd = kst("2027-02-10T00:00");

  it.each(["active", "cancel_scheduled", "past_due"] as const)("%s 구독은 기간 안이면 basic_active", (status) => {
    const result = decide(now, expiredTrial, [{ provider: "toss", status, currentPeriodEnd: periodEnd }]);
    expect(result.state).toBe("basic_active");
    expect(result.canUseAi).toBe(true);
    expect(result.activeSubscription?.status).toBe(status);
  });

  it.each(["incomplete", "expired", "refunded"] as const)("%s 구독은 기간이 남아도 권한이 없다", (status) => {
    const result = decide(now, expiredTrial, [{ provider: "toss", status, currentPeriodEnd: periodEnd }]);
    expect(result.state).toBe("expired");
    expect(result.canUseAi).toBe(false);
  });

  it("current_period_end 정각에는 이미 만료(반열린 구간)", () => {
    const sub: SubscriptionSnapshot = { provider: "toss", status: "active", currentPeriodEnd: periodEnd };
    expect(decide(new Date(periodEnd.getTime() - 1), expiredTrial, [sub]).state).toBe("basic_active");
    expect(decide(periodEnd, expiredTrial, [sub]).state).toBe("expired");
  });

  it("Apple 구독도 같은 규칙으로 판정한다(결제사 무관)", () => {
    for (const status of ["active", "cancel_scheduled", "past_due"] as const) {
      expect(decide(now, expiredTrial, [{ provider: "apple", status, currentPeriodEnd: periodEnd }]).state).toBe("basic_active");
    }
    expect(decide(now, expiredTrial, [{ provider: "apple", status: "refunded", currentPeriodEnd: periodEnd }]).state).toBe("expired");
    expect(decide(periodEnd, expiredTrial, [{ provider: "apple", status: "active", currentPeriodEnd: periodEnd }]).state).toBe("expired");
  });

  it("기간 값이 없는 구독은 권한을 주지 않는다", () => {
    expect(decide(now, expiredTrial, [{ provider: "toss", status: "active", currentPeriodEnd: null }]).state).toBe("expired");
  });

  it("basic_active가 무료 운영보다 우선한다", () => {
    const result = decide(kst("2026-12-10T12:00"), expiredTrial, [{ provider: "toss", status: "active", currentPeriodEnd: periodEnd }]);
    expect(result.state).toBe("basic_active");
  });

  it("무료 운영이 체험보다 우선한다", () => {
    expect(decide(kst("2026-12-10T12:00"), trialEnd("2026-12-08T10:00")).state).toBe("open_promo");
  });

  it("무료 운영 경계: start 포함, end−1ms 포함, end 제외, start 이전 제외", () => {
    const start = PAID_SETTINGS.openPromoStartAt;
    expect(decide(start, expiredTrial).state).toBe("open_promo");
    expect(decide(new Date(PROMO_END.getTime() - 1), expiredTrial).state).toBe("open_promo");
    expect(decide(PROMO_END, expiredTrial).state).toBe("expired");
    expect(decide(new Date(start.getTime() - 1), expiredTrial).state).toBe("expired");
    expect(decide(new Date(start.getTime() - 1), trialEnd("2026-10-30T00:00")).state).toBe("trial");
  });

  it("유료 전환 off면 기간이 지나도 모두 open_promo", () => {
    const result = decide(kst("2027-03-01T00:00"), expiredTrial, [], DEFAULT_BILLING_SETTINGS);
    expect(result.state).toBe("open_promo");
    expect(result.canUseAi).toBe(true);
  });

  it("체험 경계: trial_end−1ms trial, trial_end 정각 expired", () => {
    const end = trialEnd("2026-12-30T15:00");
    expect(decide(new Date(end.getTime() - 1), end).state).toBe("trial");
    expect(decide(end, end).state).toBe("expired");
  });

  it("체험 종료를 모르면(null) 무료 운영 밖에서 expired", () => {
    expect(decide(kst("2027-01-10T00:00"), null).state).toBe("expired");
  });

  it("canUseAi는 expired일 때만 false", () => {
    expect(decide(kst("2026-12-31T00:00"), trialEnd("2026-12-30T15:00")).canUseAi).toBe(true);
    expect(decide(kst("2026-12-31T00:00"), expiredTrial).canUseAi).toBe(false);
  });
});

describe("buildBillingNotice — L1 §4.1 기대 문구(유료 전환 on)", () => {
  it.each([
    ["E1", "2026-11-02T10:00", "2026-12-19T12:00", "open_promo", "오픈 기념 무료 이용 중 · 12월 29일까지"],
    ["E2", "2026-12-24T15:00", "2026-12-29T12:00", "open_promo", "무료 체험이 2일 남았어요"],
    ["E2", "2026-12-24T15:00", "2026-12-30T09:00", "trial", "무료 체험이 내일 15:00에 끝나요"],
    ["E2", "2026-12-24T15:00", "2026-12-31T09:00", "trial", "무료 체험이 오늘 15:00에 끝나요"],
    ["E3", "2026-12-27T15:00", "2026-12-30T12:00", "trial", "무료 체험이 4일 남았어요"],
    ["E4", "2026-12-30T15:00", "2027-01-05T20:00", "trial", "무료 체험이 내일 15:00에 끝나요"],
    ["E5", "2026-10-01T00:00", "2026-12-29T12:00", "open_promo", "오픈 기념 무료 이용 중 · 12월 29일까지"],
    ["E5", "2026-10-01T00:00", "2026-12-30T00:00", "expired", EXPIRED_NOTICE_MESSAGE],
    ["E6", "2026-10-27T12:00", "2026-11-25T12:00", "open_promo", "오픈 기념 무료 이용 중 · 12월 29일까지"],
  ] as const)("%s 가입 %s, %s 확인 → (%s) %s", (_id, signup, now, state, message) => {
    const result = notice(signup, now);
    expect(result.decision.state).toBe(state);
    expect(result.notice?.message).toBe(message);
  });

  it("문구 종류: 체험 문구는 trial, 무료 운영 문구는 open_promo, 종료는 expired", () => {
    expect(notice("2026-12-24T15:00", "2026-12-29T12:00").notice?.kind).toBe("trial");
    expect(notice("2026-11-02T10:00", "2026-12-19T12:00").notice?.kind).toBe("open_promo");
    expect(notice("2026-10-01T00:00", "2026-12-30T00:00").notice?.kind).toBe("expired");
  });

  it("종료가 KST 자정이면 시각을 \"자정\"으로 쓴다", () => {
    // 2027-01-03 00:00 가입 → 1/10 00:00 종료. 1/9에 보면 "오늘 자정", 1/8에 보면 "내일 자정".
    expect(notice("2027-01-03T00:00", "2027-01-09T10:00").notice?.message).toBe("무료 체험이 오늘 자정에 끝나요");
    expect(notice("2027-01-03T00:00", "2027-01-08T23:59").notice?.message).toBe("무료 체험이 내일 자정에 끝나요");
  });

  it("D=0은 종료 1분 전에도 \"오늘\"", () => {
    expect(notice("2026-12-30T15:00", "2027-01-06T14:59").notice?.message).toBe("무료 체험이 오늘 15:00에 끝나요");
  });

  it("체험 종료와 무료 운영 종료가 같으면 무료 운영 문구(O9 ①)", () => {
    const trialEndsAt = PROMO_END;
    const now = kst("2026-12-25T12:00");
    const decision = decide(now, trialEndsAt);
    expect(buildBillingNotice({ now, settings: PAID_SETTINGS, decision, trialEndsAt })?.message).toBe(
      "오픈 기념 무료 이용 중 · 12월 29일까지",
    );
  });

  it("basic_active면 문구가 없다(O9 ②)", () => {
    const now = kst("2026-12-19T12:00");
    const trialEndsAt = trialEnd("2026-11-02T10:00");
    const decision = decide(now, trialEndsAt, [{ provider: "apple", status: "active", currentPeriodEnd: kst("2027-01-19T00:00") }]);
    expect(buildBillingNotice({ now, settings: PAID_SETTINGS, decision, trialEndsAt })).toBeNull();
  });

  it("유료 전환 off이고 무료 운영 기간이 지났으면 문구가 없다(O9 ③)", () => {
    expect(notice("2026-10-01T00:00", "2027-01-05T12:00", DEFAULT_BILLING_SETTINGS).notice).toBeNull();
    expect(notice("2026-12-30T15:00", "2027-01-05T20:00", DEFAULT_BILLING_SETTINGS).notice).toBeNull();
  });

  it("유료 전환 off여도 무료 운영 기간 안이면 같은 문구", () => {
    expect(notice("2026-11-02T10:00", "2026-12-19T12:00", DEFAULT_BILLING_SETTINGS).notice?.message).toBe(
      "오픈 기념 무료 이용 중 · 12월 29일까지",
    );
    expect(notice("2026-12-24T15:00", "2026-12-29T12:00", DEFAULT_BILLING_SETTINGS).notice?.message).toBe(
      "무료 체험이 2일 남았어요",
    );
  });
});
