import type { CheckoutPreviewOpen, CreditCheckoutPreviewOpen } from "shared-types";
import { describe, expect, it } from "vitest";
import type { CreditPreviewState } from "./credits/useCreditCheckoutPreview";
import { derivePaywallView } from "./derivePaywallView";
import type { CheckoutPreviewState } from "./useCheckoutPreview";

const BASIC: CheckoutPreviewOpen = {
  available: true,
  blocker: null,
  ageDeclaration: "adult_19_plus",
  plan: { id: "basic_monthly", name: "Basic", amount: 27000, interval: "month" },
  todayAmount: 27000,
  nextBillingDate: "2027-01-29",
  anchorDay: 30,
  termsVersion: "v1.2",
  refundPolicyVersion: "r1",
  refundNotice: "환불",
  refundPolicyUrl: null,
  freeAccessNotice: { willForfeit: false, freeAccessEndAt: null, message: null },
  retry: null,
  otherProvider: null,
};

const CREDIT: CreditCheckoutPreviewOpen = {
  available: true,
  blocker: null,
  ageDeclaration: "adult_19_plus",
  balance: { balance: 5, paidBalance: 5, bonusBalance: 0, problems: 0 },
  creditsPerProblem: 10,
  wonPerCredit: 100,
  packs: [
    { id: "credit_30000", name: "충전권 30,000원", amount: 30000, credits: 300, bonusCredits: 20, totalCredits: 320, problems: 32 },
    { id: "credit_10000", name: "충전권 10,000원", amount: 10000, credits: 100, bonusCredits: 0, totalCredits: 100, problems: 10 },
  ],
  notices: [],
  creditRefundNotice: "환불",
  refundPolicyUrl: "/terms",
  noChargeNotice: null,
  termsVersion: "t",
  refundPolicyVersion: "r",
  pricingVersion: "p",
};

const sub = (preview: CheckoutPreviewOpen | { available: false }): CheckoutPreviewState => ({ kind: "ready", preview });
const credit = (preview: CreditCheckoutPreviewOpen | { available: false }): CreditPreviewState => ({ kind: "ready", preview });
const LOADING = { kind: "loading" } as const;
const ERROR = { kind: "error", message: "x" } as const;
const OPEN_BASIC = { plan: BASIC.plan, needsAge: false };
const OFFER = { minPackAmount: 10000, creditsPerProblem: 10, wonPerCredit: 100 };

describe("derivePaywallView", () => {
  describe("크레딧 부족(credits_exhausted) → 12D", () => {
    it("둘 다 열림: 충전 + Basic, 잔액·문제당 크레딧은 서버 값", () => {
      expect(derivePaywallView({ creditsExhausted: true, subscription: sub(BASIC), credit: credit(CREDIT) })).toEqual({
        kind: "credits-exhausted",
        basic: OPEN_BASIC,
        canCharge: true,
        balance: 5,
        creditsPerProblem: 10,
      });
    });

    it("Basic 닫힘(12D-b): basic null", () => {
      const view = derivePaywallView({ creditsExhausted: true, subscription: sub({ available: false }), credit: credit(CREDIT) });
      expect(view).toMatchObject({ kind: "credits-exhausted", basic: null, canCharge: true });
    });

    it("크레딧 미리보기가 명시적으로 available:false면 충전하기를 숨긴다", () => {
      expect(derivePaywallView({ creditsExhausted: true, subscription: sub(BASIC), credit: credit({ available: false }) })).toEqual({
        kind: "credits-exhausted",
        basic: OPEN_BASIC,
        canCharge: false,
        balance: null,
        creditsPerProblem: null,
      });
    });

    it.each([
      ["오류", ERROR],
      ["시간 초과(loading)", LOADING],
    ] as const)("크레딧 미리보기 %s: 충전하기는 유지, 잔액 행은 모름(null)", (_label, state) => {
      expect(derivePaywallView({ creditsExhausted: true, subscription: ERROR, credit: state })).toEqual({
        kind: "credits-exhausted",
        basic: null,
        canCharge: true,
        balance: null,
        creditsPerProblem: null,
      });
    });

    it("만 19세 미만 결제 불가·연령 미신고: Basic 닫힘 / needsAge", () => {
      expect(
        derivePaywallView({
          creditsExhausted: true,
          subscription: sub({ ...BASIC, blocker: "guardian_verification_unavailable" }),
          credit: credit(CREDIT),
        }).basic,
      ).toBeNull();
      expect(
        derivePaywallView({
          creditsExhausted: true,
          subscription: sub({ ...BASIC, blocker: "age_declaration_required" }),
          credit: credit(CREDIT),
        }).basic,
      ).toEqual({ plan: BASIC.plan, needsAge: true });
    });
  });

  describe("그 밖의 이유 → 크레딧 충전 열림이면 12A", () => {
    it("Basic 열림: 두 카드, 가장 싼 충전권 금액", () => {
      expect(derivePaywallView({ creditsExhausted: false, subscription: sub(BASIC), credit: credit(CREDIT) })).toEqual({
        kind: "plan-choice",
        basic: OPEN_BASIC,
        credit: OFFER,
      });
    });

    it("Basic 닫힘·오류(12A-b): basic null", () => {
      for (const subscription of [sub({ available: false }), ERROR, LOADING]) {
        expect(derivePaywallView({ creditsExhausted: false, subscription, credit: credit(CREDIT) })).toEqual({
          kind: "plan-choice",
          basic: null,
          credit: OFFER,
        });
      }
    });

    it("충전권이 없으면 12A가 아니다(BILL-2)", () => {
      expect(derivePaywallView({ creditsExhausted: false, subscription: sub(BASIC), credit: credit({ ...CREDIT, packs: [] }) }).kind).toBe(
        "subscription",
      );
    });
  });

  describe("크레딧 충전 닫힘·모름 → 기존 BILL-2", () => {
    it.each([
      ["available:false", credit({ available: false })],
      ["오류", ERROR],
      ["시간 초과", LOADING],
    ] as const)("%s + Basic 열림 → 열림 형태", (_label, state) => {
      expect(derivePaywallView({ creditsExhausted: false, subscription: sub(BASIC), credit: state })).toEqual({
        kind: "subscription",
        basic: OPEN_BASIC,
        minorUnavailable: false,
      });
    });

    it("Basic 닫힘·오류 → 닫힘 형태, 만 19세 미만이면 minorUnavailable", () => {
      expect(derivePaywallView({ creditsExhausted: false, subscription: ERROR, credit: ERROR })).toEqual({
        kind: "subscription",
        basic: null,
        minorUnavailable: false,
      });
      expect(
        derivePaywallView({
          creditsExhausted: false,
          subscription: sub({ ...BASIC, blocker: "guardian_verification_unavailable" }),
          credit: credit({ available: false }),
        }),
      ).toEqual({ kind: "subscription", basic: null, minorUnavailable: true });
    });
  });
});
