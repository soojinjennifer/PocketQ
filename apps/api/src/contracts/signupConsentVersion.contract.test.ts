import { describe, expect, it } from "vitest";
import {
  CONSENT_CUTOVER_AT,
  consentPolicyVersionOf,
  hasConsentedToVersion,
  isConsentCurrent,
  requiredConsentVersion,
} from "validation";

/**
 * AUTH-12 재동의 버전 규칙(`packages/validation`, 웹·서버 공용 — `docs/prd/L1_AUTH.md` §4.1). validation 패키지에는 테스트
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

  it("읽을 수 없는 시각이면 더 엄격한 시행 후 버전을 돌려준다", () => {
    expect(requiredConsentVersion(new Date(Number.NaN))).toBe("2026-12-30");
  });
});

describe("isConsentCurrent", () => {
  it("2026-10-29 동의는 시행 1초 전·1ms 전에는 유효하고, 시행 시각 정각부터는 유효하지 않다", () => {
    expect(isConsentCurrent(metadata("2026-10-29"), ONE_SECOND_BEFORE)).toBe(true);
    expect(isConsentCurrent(metadata("2026-10-29"), ONE_MS_BEFORE)).toBe(true);
    expect(isConsentCurrent(metadata("2026-10-29"), CUTOVER)).toBe(false);
  });

  it("2026-12-30 동의(12/22 배포 뒤 가입자·재동의 완료자)는 시행 전후 모두 유효하다", () => {
    expect(isConsentCurrent(metadata("2026-12-30"), ONE_SECOND_BEFORE)).toBe(true);
    expect(isConsentCurrent(metadata("2026-12-30"), CUTOVER)).toBe(true);
  });

  it("더 새로운 버전도 유효하다(이전이 아니면 참)", () => {
    expect(isConsentCurrent(metadata("2027-03-01"), CUTOVER)).toBe(true);
  });

  it("시행 전에는 버전 값과 관계없이 동의 기록만 있으면 유효하다 — 2026-10-26은 12/29 23:59:59에 유효, 12/30 00:00:00부터 무효", () => {
    expect(isConsentCurrent(metadata("2026-10-26"), ONE_SECOND_BEFORE)).toBe(true);
    expect(isConsentCurrent(metadata("2026-10-26"), ONE_MS_BEFORE)).toBe(true);
    expect(isConsentCurrent(metadata("2026-10-26"), CUTOVER)).toBe(false);
    // 시행 전에는 필요 버전보다 이전인 버전도 막지 않는다(12/22 배포가 누구도 새로 막지 않음).
    expect(isConsentCurrent(metadata("2026-01-01"), ONE_SECOND_BEFORE)).toBe(true);
  });

  it.each([
    ["버전 없음", metadata(undefined)],
    ["버전이 문자열이 아님", metadata(20261230)],
    ["버전 모양이 날짜가 아님", metadata("v1.2")],
    ["버전 뒤에 글자가 더 있음", metadata("2026-12-30x")],
  ])("버전을 읽을 수 없으면(%s) 유효하지 않다", (_label, value) => {
    expect(isConsentCurrent(value, CUTOVER)).toBe(false);
    expect(isConsentCurrent(value, ONE_SECOND_BEFORE)).toBe(false);
  });

  it("동의 일시가 하나라도 없으면 버전이 최신이어도 유효하지 않다", () => {
    expect(isConsentCurrent({ consent_policy_version: "2026-12-30" }, CUTOVER)).toBe(false);
    expect(isConsentCurrent({ ...metadata("2026-12-30"), terms_agreed_at: " " }, CUTOVER)).toBe(false);
    expect(isConsentCurrent(null, CUTOVER)).toBe(false);
    expect(isConsentCurrent(undefined, CUTOVER)).toBe(false);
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
