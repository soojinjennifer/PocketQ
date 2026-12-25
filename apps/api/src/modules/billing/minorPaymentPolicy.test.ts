import { describe, expect, it } from "vitest";
import { AppError } from "../../shared/errors/AppError";
import {
  CLOSED_MINOR_PAYMENT_POLICY,
  createMinorPaymentPolicies,
  createMinorPaymentPolicy,
  fixedMinorPaymentPolicy,
} from "./minorPaymentPolicy";

function thrown(fn: () => void): AppError {
  try {
    fn();
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("오류가 나지 않았습니다");
}

describe("minorPaymentPolicy", () => {
  it("본인확인 서비스가 열려 있어도 MINOR_BASIC_PURCHASE_ENABLED가 꺼져 있으면 닫힌다(기본 — 지금 동작 그대로)", () => {
    expect(createMinorPaymentPolicy({ available: true }, false).isMinorPaymentOpen()).toBe(false);
    expect(createMinorPaymentPolicy({ available: false }, false).isMinorPaymentOpen()).toBe(false);
    expect(createMinorPaymentPolicy({ available: true }, false).requiresGuardianIdentity()).toBe(false);
    expect(() => createMinorPaymentPolicy({ available: true }, false).assertMinorPaymentOpen("minor_under_19")).toThrow(AppError);
  });

  it("본인확인 서비스와 env가 둘 다 켜져야 열리고, 열리면 보호자 본인확인이 필요하다", () => {
    expect(createMinorPaymentPolicy({ available: true }, true).isMinorPaymentOpen()).toBe(true);
    expect(createMinorPaymentPolicy({ available: true }, true).requiresGuardianIdentity()).toBe(true);
    expect(createMinorPaymentPolicy({ available: false }, true).isMinorPaymentOpen()).toBe(false);
  });

  it("범위별: Basic과 충전은 각자 env로 열리고 Apple 구매는 항상 닫힌다", () => {
    const open = createMinorPaymentPolicies({ available: true }, { basic: true, credits: false });
    expect(open.basic.isMinorPaymentOpen()).toBe(true);
    expect(open.apple.isMinorPaymentOpen()).toBe(false);
    expect(open.credits.isMinorPaymentOpen()).toBe(false);
    expect(thrown(() => open.apple.assertMinorPaymentOpen("minor_under_19")).details).toEqual({ reason: "guardian_verification_unavailable" });
    expect(thrown(() => open.credits.assertMinorPaymentOpen("minor_under_19")).details).toEqual({ reason: "guardian_verification_unavailable" });
    const closed = createMinorPaymentPolicies({ available: true }, { basic: false, credits: true });
    expect(closed.basic.isMinorPaymentOpen()).toBe(false);
    expect(closed.credits.isMinorPaymentOpen()).toBe(true);
    expect(closed.credits.requiresGuardianIdentity()).toBe(true);
    expect(createMinorPaymentPolicies({ available: false }, { basic: true, credits: true }).credits.isMinorPaymentOpen()).toBe(false);
  });

  it("닫혀 있으면 미성년에게 403 guardian_consent_required + reason을 던진다", () => {
    const error = thrown(() => CLOSED_MINOR_PAYMENT_POLICY.assertMinorPaymentOpen("minor_under_19"));
    expect(error.status).toBe(403);
    expect(error.code).toBe("guardian_consent_required");
    expect(error.details).toEqual({ reason: "guardian_verification_unavailable" });
    expect(error.message).toBe("만 19세 미만은 보호자 본인확인 절차가 준비된 뒤 결제할 수 있어요.");
  });

  it("성인·미신고에는 영향이 없고, 열려 있으면 미성년도 통과한다", () => {
    expect(() => CLOSED_MINOR_PAYMENT_POLICY.assertMinorPaymentOpen("adult_19_plus")).not.toThrow();
    expect(() => CLOSED_MINOR_PAYMENT_POLICY.assertMinorPaymentOpen(null)).not.toThrow();
    expect(() => fixedMinorPaymentPolicy(true).assertMinorPaymentOpen("minor_under_19")).not.toThrow();
  });
});
