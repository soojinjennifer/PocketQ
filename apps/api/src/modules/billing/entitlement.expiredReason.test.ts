import type { BillingExpiredReason } from "shared-types";
import { describe, expect, it } from "vitest";
import { kst, PAID_SETTINGS } from "../../test-support/billingFixtures";
import { trialEndForSignup } from "./billingSettings";
import {
  APPLE_PAYMENT_FAILED_MESSAGE,
  buildBillingNotice,
  decideEntitlement,
  decideExpiredReason,
  EXPIRED_MESSAGES,
  EXPIRED_NOTICE_MESSAGE,
  expiredMessageFor,
  type LastPaidSubscriptionSnapshot,
} from "./entitlement";

/** 12/1~1/1 기간의 토스 만료 구독(아무 표시 없음 → ended). */
function sub(overrides: Partial<LastPaidSubscriptionSnapshot> = {}): LastPaidSubscriptionSnapshot {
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

const EARLY_FREE_END = kst("2026-11-01T00:00");

describe("decideExpiredReason — V-5 사유 규칙(D-3)", () => {
  const cases: [string, Date | null, LastPaidSubscriptionSnapshot | null, BillingExpiredReason][] = [
    // 1. 결제 이력 없음
    ["결제 이력 없음", EARLY_FREE_END, null, "trial_ended"],
    ["결제 이력 없음 + 체험 종료 모름", null, null, "trial_ended"],
    // 2. 종료 시각 비교
    ["무료 이용 종료가 구독 종료보다 늦음(해지 구독이라도)", kst("2027-01-05T00:00"), sub({ cancelSource: "user" }), "trial_ended"],
    ["무료 이용 종료가 구독 종료와 같음 → 구독 사유", kst("2027-01-01T00:00"), sub({ cancelSource: "user" }), "canceled"],
    ["무료 이용 종료를 모름 → 구독 사유", null, sub({ cancelSource: "user" }), "canceled"],
    [
      "환불: refundedAt 기준 비교 — 체험 종료가 환불보다 늦음",
      kst("2026-12-20T00:00"),
      sub({ status: "refunded", refundedAt: kst("2026-12-10T00:00") }),
      "trial_ended",
    ],
    [
      "환불: refundedAt 없으면 currentPeriodEnd 기준",
      kst("2026-12-20T00:00"),
      sub({ status: "refunded", refundedAt: null }),
      "refunded",
    ],
    // 3. 환불
    ["토스 환불", EARLY_FREE_END, sub({ status: "refunded", refundedAt: kst("2026-12-10T00:00") }), "refunded"],
    ["Apple 환불(자동 갱신 꺼짐이어도)", EARLY_FREE_END, sub({ provider: "apple", status: "refunded", appleAutoRenew: false }), "refunded"],
    ["환불이 해지 출처보다 우선", EARLY_FREE_END, sub({ status: "refunded", cancelSource: "admin" }), "refunded"],
    // 4. 해지
    ["cancel_source user", EARLY_FREE_END, sub({ cancelSource: "user" }), "canceled"],
    ["cancel_source app_store", EARLY_FREE_END, sub({ provider: "apple", cancelSource: "app_store" }), "canceled"],
    ["cancel_source admin", EARLY_FREE_END, sub({ cancelSource: "admin" }), "canceled"],
    ["cancel_source card_deleted", EARLY_FREE_END, sub({ cancelSource: "card_deleted" }), "canceled"],
    ["cancel_source guardian_revoked", EARLY_FREE_END, sub({ cancelSource: "guardian_revoked" }), "canceled"],
    ["cancel_scheduled(출처 없음)", EARLY_FREE_END, sub({ status: "cancel_scheduled" }), "canceled"],
    [
      "해지 출처가 갱신 실패보다 우선",
      EARLY_FREE_END,
      sub({ cancelSource: "user", lastRenewalFailedAt: kst("2027-01-01T03:00") }),
      "canceled",
    ],
    // 5. 결제 실패 — 토스
    ["토스 past_due", EARLY_FREE_END, sub({ status: "past_due" }), "payment_failed"],
    ["토스 이번 기간 갱신 실패", EARLY_FREE_END, sub({ lastRenewalFailedAt: kst("2027-01-01T03:00") }), "payment_failed"],
    ["토스 갱신 실패 = 기간 시작", EARLY_FREE_END, sub({ lastRenewalFailedAt: kst("2026-12-01T00:00") }), "payment_failed"],
    ["토스 갱신 실패가 이전 기간", EARLY_FREE_END, sub({ lastRenewalFailedAt: kst("2026-11-01T03:00") }), "ended"],
    [
      "토스 기간 시작 모름",
      EARLY_FREE_END,
      sub({ currentPeriodStart: null, lastRenewalFailedAt: kst("2027-01-01T03:00") }),
      "ended",
    ],
    ["토스 자동 갱신 값은 보지 않는다", EARLY_FREE_END, sub({ appleAutoRenew: false }), "ended"],
    // 5. 결제 실패 — Apple
    ["Apple past_due", EARLY_FREE_END, sub({ provider: "apple", status: "past_due", appleAutoRenew: true }), "payment_failed"],
    ["Apple expired + 자동 갱신 켜짐", EARLY_FREE_END, sub({ provider: "apple", appleAutoRenew: true }), "payment_failed"],
    ["Apple expired + 자동 갱신 모름", EARLY_FREE_END, sub({ provider: "apple", appleAutoRenew: null }), "payment_failed"],
    ["Apple expired + 자동 갱신 꺼짐", EARLY_FREE_END, sub({ provider: "apple", appleAutoRenew: false }), "canceled"],
    ["Apple active(기간 끝남) + 자동 갱신 꺼짐", EARLY_FREE_END, sub({ provider: "apple", status: "active", appleAutoRenew: false }), "canceled"],
    // 6. 그 밖
    ["토스 만료(표시 없음)", EARLY_FREE_END, sub(), "ended"],
    ["토스 active(기간 끝남, 만료 처리 전)", EARLY_FREE_END, sub({ status: "active" }), "ended"],
    ["Apple active(기간 끝남) + 자동 갱신 켜짐", EARLY_FREE_END, sub({ provider: "apple", status: "active", appleAutoRenew: true }), "ended"],
  ];

  it.each(cases)("%s", (_label, freeAccessEnd, last, expected) => {
    expect(decideExpiredReason({ freeAccessEnd, last })).toBe(expected);
  });
});

describe("EXPIRED_MESSAGES / expiredMessageFor — 오너 결정 문구", () => {
  it("사유별 문구", () => {
    expect(EXPIRED_MESSAGES).toEqual({
      trial_ended: "무료 체험이 종료되었어요. Basic으로 학습을 이어가세요.",
      payment_failed: "결제가 완료되지 않아 Basic 이용이 멈췄어요. 카드를 확인해 주세요.",
      canceled: "Basic 구독 기간이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요.",
      refunded: "환불이 처리되어 Basic 이용이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요.",
      ended: "Basic 구독 기간이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요.",
      // 선불 크레딧 C1(DC-5). 최종 문구는 L1 개정·Figma BILL-12D에서 확정.
      credits_exhausted: "크레딧이 부족해요. 충전하거나 Basic을 구독하면 학습을 이어갈 수 있어요.",
    });
  });

  it("기존 EXPIRED_NOTICE_MESSAGE는 trial_ended 문구(호환)", () => {
    expect(EXPIRED_NOTICE_MESSAGE).toBe(EXPIRED_MESSAGES.trial_ended);
  });

  it("Apple payment_failed만 Apple 문구", () => {
    expect(expiredMessageFor("payment_failed", "apple")).toBe(APPLE_PAYMENT_FAILED_MESSAGE);
    expect(APPLE_PAYMENT_FAILED_MESSAGE).toBe("App Store 결제가 완료되지 않아 Basic 이용이 멈췄어요. 결제 수단을 확인해 주세요.");
    expect(expiredMessageFor("payment_failed", "toss")).toBe(EXPIRED_MESSAGES.payment_failed);
    expect(expiredMessageFor("payment_failed", null)).toBe(EXPIRED_MESSAGES.payment_failed);
    for (const reason of ["trial_ended", "canceled", "refunded", "ended"] as const) {
      expect(expiredMessageFor(reason, "apple")).toBe(EXPIRED_MESSAGES[reason]);
    }
  });
});

describe("buildBillingNotice — expired 사유 입력(V-5)", () => {
  const now = kst("2027-01-10T00:00");
  const trialEndsAt = trialEndForSignup(kst("2026-10-01T00:00"), PAID_SETTINGS).trialEndsAt;
  const decision = decideEntitlement({ now, settings: PAID_SETTINGS, trialEndsAt, subscriptions: [] });

  it("사유가 없으면 trial_ended 문구(기존 동작)", () => {
    expect(buildBillingNotice({ now, settings: PAID_SETTINGS, decision, trialEndsAt })).toEqual({
      kind: "expired",
      message: EXPIRED_NOTICE_MESSAGE,
    });
  });

  it.each([
    ["trial_ended", "toss", EXPIRED_MESSAGES.trial_ended],
    ["payment_failed", "toss", EXPIRED_MESSAGES.payment_failed],
    ["payment_failed", "apple", APPLE_PAYMENT_FAILED_MESSAGE],
    ["canceled", "apple", EXPIRED_MESSAGES.canceled],
    ["refunded", "toss", EXPIRED_MESSAGES.refunded],
    ["ended", null, EXPIRED_MESSAGES.ended],
  ] as const)("%s(%s) → kind expired + 사유 문구", (reason, provider, message) => {
    expect(buildBillingNotice({ now, settings: PAID_SETTINGS, decision, trialEndsAt, expired: { reason, provider } })).toEqual({
      kind: "expired",
      message,
    });
  });

  it("expired가 아니면 사유 입력을 무시한다", () => {
    const trialNow = kst("2026-12-30T09:00");
    const trialEnd = kst("2026-12-31T15:00");
    const trialDecision = decideEntitlement({ now: trialNow, settings: PAID_SETTINGS, trialEndsAt: trialEnd, subscriptions: [] });
    expect(
      buildBillingNotice({
        now: trialNow,
        settings: PAID_SETTINGS,
        decision: trialDecision,
        trialEndsAt: trialEnd,
        expired: { reason: "refunded", provider: "toss" },
      }),
    ).toEqual({ kind: "trial", message: "무료 체험이 내일 15:00에 끝나요" });
  });
});
