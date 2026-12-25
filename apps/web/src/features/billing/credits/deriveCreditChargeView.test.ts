import type { CreditCheckoutPreviewOpen } from "shared-types";
import { describe, expect, it } from "vitest";
import { deriveCreditChargeView, isCenteredCreditView } from "./deriveCreditChargeView";

const OPEN: CreditCheckoutPreviewOpen = {
  available: true,
  blocker: null,
  ageDeclaration: "adult_19_plus",
  balance: { balance: 0, paidBalance: 0, bonusBalance: 0, problems: 0 },
  creditsPerProblem: 10,
  wonPerCredit: 100,
  packs: [{ id: "a", name: "A", amount: 10000, credits: 100, bonusCredits: 0, totalCredits: 100, problems: 10 }],
  notices: [],
  creditRefundNotice: "x",
  refundPolicyUrl: "/r",
  noChargeNotice: null,
  termsVersion: "t",
  refundPolicyVersion: "r",
  pricingVersion: "p",
};

describe("deriveCreditChargeView", () => {
  it.each([
    [{ preview: null, failed: false }, "loading"],
    [{ preview: null, failed: true }, "error"],
    [{ preview: { available: false } as const, failed: false }, "closed"],
    [{ preview: OPEN, failed: false }, "checkout"],
    [{ preview: { ...OPEN, packs: [] }, failed: false }, "empty"],
    [{ preview: { ...OPEN, blocker: "age_declaration_required" as const }, failed: false }, "age"],
    [{ preview: { ...OPEN, blocker: "guardian_verification_unavailable" as const }, failed: false }, "minorUnavailable"],
    [{ preview: { ...OPEN, blocker: "guardian_consent_required" as const }, failed: false }, "checkout"],
    [{ preview: { ...OPEN, blocker: "guardian_pending" as const }, failed: false }, "guardianWaiting"],
    [{ preview: { ...OPEN, blocker: "credit_payment_in_progress" as const }, failed: false }, "inProgress"],
  ])("%o → %s", (input, view) => {
    expect(deriveCreditChargeView(input)).toBe(view);
  });

  it("충전·보호자 정보·대기 화면만 위쪽 정렬", () => {
    expect(isCenteredCreditView("checkout")).toBe(false);
    expect(isCenteredCreditView("guardianForm")).toBe(false);
    expect(isCenteredCreditView("guardianWaiting")).toBe(false);
    expect(isCenteredCreditView("minorUnavailable")).toBe(true);
  });
});
