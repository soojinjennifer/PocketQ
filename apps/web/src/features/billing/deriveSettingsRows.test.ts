import type { BillingStatusResponse, BillingSubscriptionResponse } from "shared-types";
import { describe, expect, it } from "vitest";
import { deriveUnsubscribedSettingsRows, planSummaryTone } from "./deriveSettingsRows";
import { deriveSettingsSubscription } from "./deriveSettingsSubscription";

const NO_ACTIONS = { cancel: false, undoCancel: false, changeCard: false, retry: false, manageInAppStore: false };

function status(overrides: Partial<BillingStatusResponse>): BillingStatusResponse {
  return {
    entitlement: "open_promo",
    canUseAi: true,
    freeAccessEndAt: "2026-12-29T15:00:00.000Z",
    trialEndsAt: null,
    openPromoEndAt: "2026-12-29T15:00:00.000Z",
    notice: { kind: "open_promo", message: "12월 29일까지 무료로 이용할 수 있어요." },
    subscription: null,
    serverNow: "2026-12-08T03:00:00.000Z",
    checkoutAvailable: false,
    ...overrides,
  };
}

function sub(overrides: Partial<BillingSubscriptionResponse>): BillingSubscriptionResponse {
  return {
    provider: null,
    status: null,
    planName: null,
    amount: null,
    currentPeriodEnd: null,
    currentPeriodLastDay: null,
    nextBillingDate: null,
    usableUntilDate: null,
    cancelScheduled: false,
    canUndoCancel: false,
    card: null,
    cardStatus: null,
    pastDue: null,
    guardian: null,
    actions: NO_ACTIONS,
    notice: null,
    recentPayments: [],
    ...overrides,
  };
}

const TOSS_ACTIVE = sub({
  provider: "toss",
  status: "active",
  planName: "Basic",
  amount: 27000,
  nextBillingDate: "2027-01-30",
  card: { company: "신한", numberMasked: "****1234" },
  cardStatus: "active",
  actions: { ...NO_ACTIONS, cancel: true, changeCard: true },
});

describe("planSummaryTone", () => {
  it("무료 운영·체험(10A)은 free, 이용 종료(10B)는 ended, Basic 권한은 basic", () => {
    const none = deriveSettingsSubscription(null);
    expect(planSummaryTone(status({ entitlement: "open_promo" }), none)).toBe("free");
    expect(planSummaryTone(status({ entitlement: "trial" }), none)).toBe("free");
    expect(planSummaryTone(status({ entitlement: "expired" }), none)).toBe("ended");
    expect(planSummaryTone(status({ entitlement: "basic_active" }), none)).toBe("basic");
    // 선불 크레딧(C1): 전용 색(BILL-10F) 결정 전까지 free 계열
    expect(planSummaryTone(status({ entitlement: "credit", notice: null }), none)).toBe("free");
  });

  it("구독 요약이 있으면(10C/10D/10E — 결제 실패로 권한이 끝나도) basic", () => {
    const pastDue = deriveSettingsSubscription({ ...TOSS_ACTIVE, status: "past_due", nextBillingDate: null, notice: "결제 실패" });
    expect(planSummaryTone(status({ entitlement: "expired" }), pastDue)).toBe("basic");
    const apple = deriveSettingsSubscription({ ...TOSS_ACTIVE, provider: "apple", card: null, cardStatus: null });
    expect(planSummaryTone(status({ entitlement: "basic_active" }), apple)).toBe("basic");
  });
});

describe("deriveUnsubscribedSettingsRows", () => {
  const EMPTY = sub({});

  it("10A 결제 닫힘: '구독 신청 및 관리 · 오픈 무료 이용 중' 정보 행(이동 없음) + 결제 내역·카드 변경 '없음'", () => {
    expect(
      deriveUnsubscribedSettingsRows({
        status: status({ entitlement: "open_promo" }),
        managed: deriveSettingsSubscription(EMPTY),
        subscription: EMPTY,
        checkoutAvailable: false,
        planOffer: undefined,
      }),
    ).toEqual({
      entryRow: { label: "구독 신청 및 관리", value: "오픈 무료 이용 중", to: undefined },
      paymentsNone: true,
      cardChangeNone: true,
    });
  });

  it("10A 결제 열림(체험): '구독 신청 및 관리 · 무료 체험 이용 중' → 구독 신청", () => {
    const rows = deriveUnsubscribedSettingsRows({
      status: status({ entitlement: "trial", checkoutAvailable: true }),
      managed: deriveSettingsSubscription(EMPTY),
      subscription: EMPTY,
      checkoutAvailable: true,
      planOffer: "Basic 월 27,000원",
    });
    expect(rows.entryRow).toEqual({ label: "구독 신청 및 관리", value: "무료 체험 이용 중", to: "/billing/subscribe" });
  });

  it("선불 크레딧(C1): '구독 신청 및 관리 · 선불 크레딧 이용 중'(\"이용 중\" 한 번만)", () => {
    const rows = deriveUnsubscribedSettingsRows({
      status: status({ entitlement: "credit", notice: null, checkoutAvailable: true }),
      managed: deriveSettingsSubscription(EMPTY),
      subscription: EMPTY,
      checkoutAvailable: true,
      planOffer: "Basic 월 27,000원",
    });
    expect(rows.entryRow).toEqual({ label: "구독 신청 및 관리", value: "선불 크레딧 이용 중", to: "/billing/subscribe" });
    expect(rows.entryRow?.value).not.toMatch(/이용 중 이용 중/);
  });

  it("10B 결제 열림: '구독 신청 · Basic 월 27,000원' → 구독 신청 + '없음' 2행", () => {
    expect(
      deriveUnsubscribedSettingsRows({
        status: status({ entitlement: "expired", checkoutAvailable: true }),
        managed: deriveSettingsSubscription(EMPTY),
        subscription: EMPTY,
        checkoutAvailable: true,
        planOffer: "Basic 월 27,000원",
      }),
    ).toEqual({
      entryRow: { label: "구독 신청", value: "Basic 월 27,000원", to: "/billing/subscribe" },
      paymentsNone: true,
      cardChangeNone: true,
    });
  });

  it("10B 결제 닫힘: 구독 신청 행 없음(Q-O1), '없음' 2행은 그대로", () => {
    expect(
      deriveUnsubscribedSettingsRows({
        status: status({ entitlement: "expired" }),
        managed: deriveSettingsSubscription(EMPTY),
        subscription: EMPTY,
        checkoutAvailable: false,
        planOffer: undefined,
      }),
    ).toEqual({ entryRow: null, paymentsNone: true, cardChangeNone: true });
  });

  it("구독 정보 조회 전·실패면 '없음' 행을 그리지 않는다(이력을 모름)", () => {
    const rows = deriveUnsubscribedSettingsRows({
      status: status({ entitlement: "open_promo" }),
      managed: deriveSettingsSubscription(null),
      subscription: null,
      checkoutAvailable: false,
      planOffer: undefined,
    });
    expect(rows.entryRow).toEqual({ label: "구독 신청 및 관리", value: "오픈 무료 이용 중", to: undefined });
    expect(rows.paymentsNone).toBe(false);
    expect(rows.cardChangeNone).toBe(false);
  });

  it("만료 + 이력: 결제 내역은 기존 링크 행이라 '없음' 아님, 토스 카드 변경 불가면 '없음'", () => {
    const expired = { ...TOSS_ACTIVE, status: "expired" as const, nextBillingDate: null, actions: NO_ACTIONS };
    const rows = deriveUnsubscribedSettingsRows({
      status: status({ entitlement: "expired" }),
      managed: deriveSettingsSubscription(expired),
      subscription: expired,
      checkoutAvailable: false,
      planOffer: undefined,
    });
    expect(rows.paymentsNone).toBe(false);
    expect(rows.cardChangeNone).toBe(true);
  });

  it("Apple 이력(만료)이면 카드 변경 행은 '없음'으로도 그리지 않는다(L1 §4.4, DA7-7)", () => {
    const appleEnded = sub({ provider: "apple", status: "expired", planName: "Basic" });
    const rows = deriveUnsubscribedSettingsRows({
      status: status({ entitlement: "expired" }),
      managed: deriveSettingsSubscription(appleEnded),
      subscription: appleEnded,
      checkoutAvailable: false,
      planOffer: undefined,
    });
    expect(rows.paymentsNone).toBe(false);
    expect(rows.cardChangeNone).toBe(false);
  });

  it("구독 관리 행이 있는 상태(10C/10D/10E)와 Basic 권한은 판정하지 않는다", () => {
    expect(
      deriveUnsubscribedSettingsRows({
        status: status({ entitlement: "basic_active" }),
        managed: deriveSettingsSubscription(TOSS_ACTIVE),
        subscription: TOSS_ACTIVE,
        checkoutAvailable: true,
        planOffer: "Basic 월 27,000원",
      }),
    ).toEqual({ entryRow: null, paymentsNone: false, cardChangeNone: false });
    expect(
      deriveUnsubscribedSettingsRows({
        status: status({ entitlement: "basic_active" }),
        managed: deriveSettingsSubscription(EMPTY),
        subscription: EMPTY,
        checkoutAvailable: true,
        planOffer: "Basic 월 27,000원",
      }),
    ).toEqual({ entryRow: null, paymentsNone: false, cardChangeNone: false });
  });
});
