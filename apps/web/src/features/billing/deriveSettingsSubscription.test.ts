import type { BillingSubscriptionResponse } from "shared-types";
import { describe, expect, it } from "vitest";
import { deriveSettingsSubscription } from "./deriveSettingsSubscription";

const NO_ACTIONS = { cancel: false, undoCancel: false, changeCard: false, retry: false, manageInAppStore: false };

function sub(overrides: Partial<BillingSubscriptionResponse>): BillingSubscriptionResponse {
  return {
    provider: "toss",
    status: "active",
    planName: "Basic",
    amount: 27000,
    currentPeriodEnd: "2027-01-29T15:00:00.000Z",
    currentPeriodLastDay: "2027-01-29",
    nextBillingDate: "2027-01-30",
    usableUntilDate: null,
    cancelScheduled: false,
    canUndoCancel: false,
    card: { company: "신한", numberMasked: "****1234" },
    cardStatus: "active",
    pastDue: null,
    guardian: null,
    actions: { ...NO_ACTIONS, cancel: true, changeCard: true },
    notice: null,
    recentPayments: [],
    ...overrides,
  };
}

describe("deriveSettingsSubscription", () => {
  it("조회 전·실패면 2단계 표시 그대로(모든 행 없음)", () => {
    expect(deriveSettingsSubscription(null)).toEqual({
      summary: null,
      manageRow: null,
      undoRow: false,
      paymentsRow: false,
      cardChangeRow: null,
    });
  });

  it("10C active", () => {
    expect(deriveSettingsSubscription(sub({}))).toEqual({
      summary: { plan: "Basic", message: "다음 결제일 2027년 1월 30일" },
      manageRow: { label: "구독 신청 및 관리", value: "Basic" },
      undoRow: false,
      paymentsRow: true,
      cardChangeRow: { value: "신한 ****1234" },
    });
  });

  it("10D cancel_scheduled", () => {
    expect(
      deriveSettingsSubscription(
        sub({ status: "cancel_scheduled", nextBillingDate: null, usableUntilDate: "2027-01-29", canUndoCancel: true }),
      ),
    ).toEqual({
      summary: { plan: "Basic(해지 예약)", message: "1월 29일까지 이용 가능" },
      manageRow: { label: "구독 관리" },
      undoRow: true,
      paymentsRow: true,
      cardChangeRow: { value: "신한 ****1234" },
    });
  });

  it("past_due는 10C 변형(서버 안내 문구), 카드 변경 불가면 행 없음", () => {
    const view = deriveSettingsSubscription(sub({ status: "past_due", nextBillingDate: null, notice: "결제가 완료되지 않았어요.", actions: NO_ACTIONS }));
    expect(view.summary).toEqual({ plan: "Basic", message: "결제가 완료되지 않았어요." });
    expect(view.cardChangeRow).toBeNull();
  });

  it("만료·이력만 있음: 결제 내역 행만, Apple 진행 중: 구독 관리 + 결제 내역", () => {
    const expired = deriveSettingsSubscription(sub({ status: "expired" }));
    expect(expired.manageRow).toBeNull();
    expect(expired.paymentsRow).toBe(true);
    const apple = deriveSettingsSubscription(sub({ provider: "apple" }));
    expect(apple.manageRow).toEqual({ label: "구독 관리" });
    expect(apple.cardChangeRow).toBeNull();
    const none = deriveSettingsSubscription(sub({ provider: null, status: null, recentPayments: [] }));
    expect(none.paymentsRow).toBe(false);
  });
});
