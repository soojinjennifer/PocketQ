import { describe, expect, it } from "vitest";
import { AppError } from "../../shared/errors/AppError";
import {
  CLOSED_MINOR_PAYMENT_POLICY,
  GUARDIAN_IDENTITY_FLOW_READY,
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
  it("보호자 흐름이 본인확인을 부르지 않는 동안 코드 상수는 false다(env로 열 수 없음)", () => {
    expect(GUARDIAN_IDENTITY_FLOW_READY).toBe(false);
  });

  it("본인확인 서비스가 열려 있어도 흐름 상수가 false면 닫힌다", () => {
    expect(createMinorPaymentPolicy({ available: true }).isMinorPaymentOpen()).toBe(false);
    expect(createMinorPaymentPolicy({ available: false }).isMinorPaymentOpen()).toBe(false);
  });

  it("본인확인 서비스와 흐름이 둘 다 준비되어야 열린다", () => {
    expect(createMinorPaymentPolicy({ available: true }, true).isMinorPaymentOpen()).toBe(true);
    expect(createMinorPaymentPolicy({ available: false }, true).isMinorPaymentOpen()).toBe(false);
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
