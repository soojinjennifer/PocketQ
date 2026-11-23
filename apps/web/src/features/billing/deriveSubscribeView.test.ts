import type { CheckoutPreviewOpen } from "shared-types";
import { describe, expect, it } from "vitest";
import { deriveSubscribeView } from "./deriveSubscribeView";

const OPEN: CheckoutPreviewOpen = {
  available: true,
  blocker: null,
  ageDeclaration: "adult_19_plus",
  plan: { id: "basic_monthly", name: "Basic", amount: 27000, interval: "month" },
  todayAmount: 27000,
  nextBillingDate: "2027-01-14",
  anchorDay: 15,
  termsVersion: "v1.2",
  refundPolicyVersion: "r1",
  refundNotice: "환불 안내",
  refundPolicyUrl: null,
  freeAccessNotice: { willForfeit: false, freeAccessEndAt: null, message: null },
  retry: null,
  otherProvider: null,
};

const BASE = { failed: false, editingGuardian: false, usingNewCard: false };

describe("deriveSubscribeView", () => {
  it("조회 전 loading, 실패 error, 닫힘 unavailable", () => {
    expect(deriveSubscribeView({ ...BASE, preview: null })).toBe("loading");
    expect(deriveSubscribeView({ ...BASE, preview: null, failed: true })).toBe("error");
    expect(deriveSubscribeView({ ...BASE, preview: { available: false } })).toBe("unavailable");
  });

  it.each([
    ["other_provider", "otherProvider"],
    ["already_subscribed", "alreadySubscribed"],
    ["age_declaration_required", "age"],
    ["guardian_consent_required", "guardianForm"],
    ["guardian_pending", "guardianWaiting"],
  ] as const)("blocker %s → %s", (blocker, view) => {
    expect(deriveSubscribeView({ ...BASE, preview: { ...OPEN, blocker } })).toBe(view);
  });

  it("대기 중 정보 수정이면 보호자 입력", () => {
    expect(
      deriveSubscribeView({
        ...BASE,
        editingGuardian: true,
        preview: { ...OPEN, blocker: "guardian_pending" },
      }),
    ).toBe("guardianForm");
  });

  it("막힘 없으면 checkout, 재결제 가능하면 retry(다른 카드 선택 시 checkout)", () => {
    expect(deriveSubscribeView({ ...BASE, preview: OPEN })).toBe("checkout");
    const retry = {
      ...OPEN,
      retry: {
        available: true,
        card: { company: "신한", numberMasked: "****1234" },
        lastFailureMessage: null,
        consentRequired: false,
      },
    };
    expect(deriveSubscribeView({ ...BASE, preview: retry })).toBe("retry");
    expect(deriveSubscribeView({ ...BASE, preview: retry, usingNewCard: true })).toBe("checkout");
  });
});
