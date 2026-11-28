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

  it("만료·이력만 있음: 결제 내역 행만", () => {
    const expired = deriveSettingsSubscription(sub({ status: "expired" }));
    expect(expired.manageRow).toBeNull();
    expect(expired.paymentsRow).toBe(true);
    const none = deriveSettingsSubscription(sub({ provider: null, status: null, recentPayments: [] }));
    expect(none.paymentsRow).toBe(false);
  });

  const APPLE = { provider: "apple" as const, card: null, cardStatus: null };
  // 서버가 Apple에 changeCard를 잘못 줘도 카드 변경 행을 그리지 않는지 함께 본다.
  const WRONG_ACTIONS = { ...NO_ACTIONS, changeCard: true, undoCancel: true };

  it("10E apple_active: 'Basic · App Store 결제'·'다음 갱신 예정 1월 30일', 구독 신청 및 관리 Basic, 카드 변경 없음", () => {
    expect(deriveSettingsSubscription(sub({ ...APPLE, actions: WRONG_ACTIONS }))).toEqual({
      summary: { plan: "Basic · App Store 결제", message: "다음 갱신 예정 1월 30일" },
      manageRow: { label: "구독 신청 및 관리", value: "Basic" },
      undoRow: false,
      paymentsRow: true,
      cardChangeRow: null,
    });
  });

  it("10E apple_cancel_scheduled: '(해지 예약) · App Store 결제'·시각 포함 이용 기간, 구독 관리, 해지 취소·카드 변경 없음", () => {
    expect(
      deriveSettingsSubscription(
        sub({
          ...APPLE,
          status: "cancel_scheduled",
          nextBillingDate: null,
          canUndoCancel: true,
          currentPeriodEnd: "2027-01-30T05:05:00.000Z",
          actions: WRONG_ACTIONS,
        }),
      ),
    ).toEqual({
      summary: { plan: "Basic(해지 예약) · App Store 결제", message: "1월 30일 14:05까지 이용 가능" },
      manageRow: { label: "구독 관리" },
      undoRow: false,
      paymentsRow: true,
      cardChangeRow: null,
    });
  });

  it("10E apple_past_due: 서버 문구 우선, 없으면 L1 :526 문구", () => {
    const withNotice = deriveSettingsSubscription(sub({ ...APPLE, status: "past_due", nextBillingDate: null, notice: "서버 문구", actions: WRONG_ACTIONS }));
    expect(withNotice.summary).toEqual({ plan: "Basic · App Store 결제", message: "서버 문구" });
    expect(withNotice.manageRow).toEqual({ label: "구독 신청 및 관리", value: "Basic" });
    expect(withNotice.cardChangeRow).toBeNull();
    const fallback = deriveSettingsSubscription(sub({ ...APPLE, status: "past_due", nextBillingDate: null }));
    expect(fallback.summary?.message).toBe("App Store에서 결제 수단을 확인하거나 구독을 해지해 주세요.");
  });

  it("10E apple_ended: 2단계 표시(요약·관리 행 없음) + 이력이 있으면 결제 내역", () => {
    for (const status of ["expired", "refunded"] as const) {
      expect(deriveSettingsSubscription(sub({ ...APPLE, status, nextBillingDate: null, actions: WRONG_ACTIONS }))).toEqual({
        summary: null,
        manageRow: null,
        undoRow: false,
        paymentsRow: true,
        cardChangeRow: null,
      });
    }
  });
});
