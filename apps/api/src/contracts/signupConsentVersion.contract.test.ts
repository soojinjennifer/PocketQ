import { describe, expect, it } from "vitest";
import {
  CONSENT_CUTOVER_AT,
  consentPolicyVersionOf,
  hasConsentedToVersion,
  isConsentCurrent,
  requiredConsentVersion,
} from "validation";

/**
 * 가입 동의 버전 규칙(`packages/validation`, 웹·서버 공용 — `docs/prd/L1_AUTH.md` §4.1). validation 패키지에는 테스트
 * 실행기가 없어 서버 계약 테스트로 고정한다. 시각은 모두 주입한다(실제 시계 없음).
 */

const AGREED_AT = "2026-11-01T00:00:00.000Z";

function metadata(version: unknown): Record<string, unknown> {
  return {
    age14_confirmed_at: AGREED_AT,
    terms_agreed_at: AGREED_AT,
    privacy_agreed_at: AGREED_AT,
    consent_policy_version: version,
  };
}

/** 2026-12-30 00:00:00 KST. */
const CUTOVER = new Date("2026-12-30T00:00:00+09:00");
/** 2026-12-29 23:59:59 KST. */
const ONE_SECOND_BEFORE = new Date("2026-12-29T23:59:59+09:00");
const ONE_MS_BEFORE = new Date(CUTOVER.getTime() - 1);

// `requiredConsentVersion`은 새로 기록할 버전만 정한다(유효 판정에는 쓰지 않는다).
describe("requiredConsentVersion", () => {
  it("시행 시각은 2026-12-30 00:00 KST(= 2026-12-29T15:00:00Z)다", () => {
    expect(new Date(CONSENT_CUTOVER_AT).getTime()).toBe(CUTOVER.getTime());
  });

  it("2026-12-29 23:59:59 KST와 1ms 전에는 2026-10-29다", () => {
    expect(requiredConsentVersion(ONE_SECOND_BEFORE)).toBe("2026-10-29");
    expect(requiredConsentVersion(ONE_MS_BEFORE)).toBe("2026-10-29");
  });

  it("2026-12-30 00:00:00 KST 정각부터 2026-12-30이다", () => {
    expect(requiredConsentVersion(CUTOVER)).toBe("2026-12-30");
    expect(requiredConsentVersion(new Date("2027-06-01T00:00:00Z"))).toBe("2026-12-30");
  });

  it("읽을 수 없는 시각이면 시행 후 버전을 돌려준다", () => {
    expect(requiredConsentVersion(new Date(Number.NaN))).toBe("2026-12-30");
  });
});

describe("isConsentCurrent", () => {
  // 일괄 재동의 폐지(`docs/legal/POLICY_2026-12.md` §5): 완전한 동의 기록이면 버전 값·판정 시각과 관계없이 유효하다.
  it.each(["2026-10-26", "2026-10-29", "2026-12-30", "2027-03-01", "2026-01-01"])(
    "%s 동의는 시행 시각·1/22 적용일 뒤에도 유효하다",
    (version) => {
      expect(isConsentCurrent(metadata(version))).toBe(true);
    },
  );

  it.each([
    ["버전 없음", metadata(undefined)],
    ["버전이 문자열이 아님", metadata(20261230)],
    ["버전 모양이 날짜가 아님", metadata("v1.2")],
    ["버전 뒤에 글자가 더 있음", metadata("2026-12-30x")],
  ])("버전을 읽을 수 없으면(%s) 유효하지 않다", (_label, value) => {
    expect(isConsentCurrent(value)).toBe(false);
  });

  it("동의 일시가 하나라도 없으면 버전이 최신이어도 유효하지 않다", () => {
    expect(isConsentCurrent({ consent_policy_version: "2026-12-30" })).toBe(false);
    expect(isConsentCurrent({ ...metadata("2026-12-30"), terms_agreed_at: " " })).toBe(false);
    expect(isConsentCurrent(null)).toBe(false);
    expect(isConsentCurrent(undefined)).toBe(false);
  });
});

describe("hasConsentedToVersion / consentPolicyVersionOf", () => {
  it("지정한 버전 이상에 동의했는지만 본다(시각 무관)", () => {
    expect(hasConsentedToVersion(metadata("2026-12-30"), "2026-12-30")).toBe(true);
    expect(hasConsentedToVersion(metadata("2026-10-29"), "2026-12-30")).toBe(false);
    expect(hasConsentedToVersion({ consent_policy_version: "2026-12-30" }, "2026-12-30")).toBe(false);
  });

  it("YYYY-MM-DD 모양일 때만 버전을 돌려준다", () => {
    expect(consentPolicyVersionOf(metadata("2026-12-30"))).toBe("2026-12-30");
    expect(consentPolicyVersionOf(metadata("2026-12-3"))).toBeNull();
    expect(consentPolicyVersionOf("2026-12-30")).toBeNull();
  });
});
