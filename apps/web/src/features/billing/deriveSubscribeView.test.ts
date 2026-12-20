import type { CheckoutPreviewOpen } from "shared-types";
import { describe, expect, it } from "vitest";
import type { CheckoutBlocker } from "shared-types";
import { deriveSubscribeView, isCenteredSubscribeView, otherProviderCopy } from "./deriveSubscribeView";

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
    ["free_access_active", "freeAccessActive"],
    ["age_declaration_required", "age"],
    ["guardian_consent_required", "guardianForm"],
    ["guardian_pending", "guardianWaiting"],
    ["guardian_verification_unavailable", "minorUnavailable"],
  ] as const)("blocker %s → %s", (blocker, view) => {
    expect(deriveSubscribeView({ ...BASE, preview: { ...OPEN, blocker } })).toBe(view);
  });

  it("만 19세 미만 결제 불가: 정보 수정 중이어도 보호자 입력을 열지 않고, 가운데 정렬 안내", () => {
    const preview = { ...OPEN, blocker: "guardian_verification_unavailable" as const, ageDeclaration: "minor_under_19" as const };
    expect(deriveSubscribeView({ ...BASE, editingGuardian: true, preview })).toBe("minorUnavailable");
    expect(isCenteredSubscribeView("minorUnavailable")).toBe(true);
  });

  it("웹이 모르는 blocker(서버 선배포)는 신청 UI 없이 unavailable", () => {
    const unknown = "some_future_blocker" as unknown as CheckoutBlocker;
    expect(deriveSubscribeView({ ...BASE, preview: { ...OPEN, blocker: unknown } })).toBe("unavailable");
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

describe("otherProviderCopy (9A `491:553`, 3A W5)", () => {
  const PATH = "구독 관리는 iPad 설정 > Apple 계정 > 구독에서 할 수 있어요.";

  it("Apple active·cancel_scheduled·필드 없음(구 서버): '이용 중이에요' + Figma Notice 문구", () => {
    for (const otherProvider of [
      { provider: "apple" as const, status: "active" as const },
      { provider: "apple" as const, status: "cancel_scheduled" as const },
      null,
    ]) {
      expect(otherProviderCopy(otherProvider)).toEqual({ title: "App Store에서 결제한 구독이 이용 중이에요", lines: [PATH] });
    }
  });

  it("Apple past_due: '구독이 있어요' + L1 :526 문구 + 경로", () => {
    expect(otherProviderCopy({ provider: "apple", status: "past_due" })).toEqual({
      title: "App Store에서 결제한 구독이 있어요",
      lines: ["App Store에서 결제 수단을 확인하거나 구독을 해지해 주세요.", PATH],
    });
  });
});
