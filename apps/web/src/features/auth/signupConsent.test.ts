import type { User } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import {
  buildSignupConsentMetadata,
  consentPolicyVersionAt,
  hasAgreedToLatestConsent,
  hasSignupConsent,
  isConsentComplete,
  isRevisedConsentVersion,
  isSignupConsentCurrent,
  needsConsentGate,
} from "./signupConsent";

function userWith(metadata: object): User {
  return { user_metadata: metadata } as User;
}

const OLD_AT = "2026-11-01T00:00:00.000Z";
/** 12/22 배포 전 동의(버전 2026-10-29, 이력 배열 없음). */
const OLD_METADATA = {
  nickname: "새싹",
  age14_confirmed_at: OLD_AT,
  terms_agreed_at: OLD_AT,
  privacy_agreed_at: OLD_AT,
  consent_policy_version: "2026-10-29",
};
/** 2026-12-30 00:00:00 KST와 그 1초 전, 기존 회원 적용일 2027-01-22 00:00:00 KST. */
const CUTOVER = new Date("2026-12-30T00:00:00+09:00");
const ONE_SECOND_BEFORE = new Date("2026-12-29T23:59:59+09:00");
const MEMBER_EFFECTIVE = new Date("2027-01-22T00:00:00+09:00");

describe("signupConsent", () => {
  describe("consentPolicyVersionAt — 기록할 버전(시각 기준)", () => {
    it("12/22 배포 직후~12/29 23:59:59.999 KST 가입은 현행본 2026-10-29를 기록한다", () => {
      expect(consentPolicyVersionAt(new Date("2026-12-22T18:00:00+09:00"))).toBe("2026-10-29");
      expect(consentPolicyVersionAt(ONE_SECOND_BEFORE)).toBe("2026-10-29");
      expect(consentPolicyVersionAt(new Date(CUTOVER.getTime() - 1))).toBe("2026-10-29");
    });

    it("12/30 00:00:00 KST 정각부터는 개정본 2026-12-30을 기록한다", () => {
      expect(consentPolicyVersionAt(CUTOVER)).toBe("2026-12-30");
      expect(consentPolicyVersionAt(MEMBER_EFFECTIVE)).toBe("2026-12-30");
    });

    it("개정본 판정은 2026-12-30 이상이다", () => {
      expect(isRevisedConsentVersion("2026-10-29")).toBe(false);
      expect(isRevisedConsentVersion("2026-12-30")).toBe(true);
      expect(isRevisedConsentVersion("2027-03-01")).toBe(true);
    });
  });

  it("가입 경계: 12/29 23:59:59 KST 가입은 2026-10-29, 12/30 00:00:00 KST 가입은 2026-12-30을 기록한다", () => {
    const before = buildSignupConsentMetadata(ONE_SECOND_BEFORE);
    expect(before.consent_policy_version).toBe("2026-10-29");
    expect(before.consent_history).toEqual([
      { version: "2026-10-29", agreed_at: ONE_SECOND_BEFORE.toISOString(), age_band: "14_plus", source: "register" },
    ]);

    const at = buildSignupConsentMetadata(CUTOVER);
    expect(at.consent_policy_version).toBe("2026-12-30");
    expect(at.consent_history).toEqual([
      { version: "2026-12-30", agreed_at: CUTOVER.toISOString(), age_band: "14_plus", source: "register" },
    ]);
  });

  it("buildSignupConsentMetadata는 세 일시를 같은 ISO 시각으로, 버전·연령 구분·이력과 함께 만든다", () => {
    const now = new Date("2026-12-22T01:02:03.000Z");

    expect(buildSignupConsentMetadata(now)).toEqual({
      age14_confirmed_at: "2026-12-22T01:02:03.000Z",
      terms_agreed_at: "2026-12-22T01:02:03.000Z",
      privacy_agreed_at: "2026-12-22T01:02:03.000Z",
      consent_policy_version: "2026-10-29",
      age_band: "14_plus",
      consent_history: [
        { version: "2026-10-29", agreed_at: "2026-12-22T01:02:03.000Z", age_band: "14_plus", source: "register" },
      ],
    });
  });

  it("policyVersion을 넘기면 시각과 관계없이 그 버전(화면이 보여 준 문서)을 기록한다", () => {
    const metadata = buildSignupConsentMetadata(CUTOVER, "register", undefined, "2026-10-29");
    expect(metadata.consent_policy_version).toBe("2026-10-29");
    expect(metadata.consent_history[0]?.version).toBe("2026-10-29");
  });

  it("이력 배열이 없는 기존 기록에 새 동의를 저장하면 기존 필드를 migrated 첫 항목으로 옮긴 뒤 새 항목을 더한다", () => {
    const now = new Date("2026-12-30T01:00:00.000Z");

    const metadata = buildSignupConsentMetadata(now, "gate", OLD_METADATA);

    expect(metadata.consent_history).toEqual([
      { version: "2026-10-29", agreed_at: OLD_AT, age_band: "14_plus", source: "migrated" },
      { version: "2026-12-30", agreed_at: now.toISOString(), age_band: "14_plus", source: "gate" },
    ]);
    expect(metadata.age14_confirmed_at).toBe(now.toISOString());
    expect(metadata.consent_policy_version).toBe("2026-12-30");
  });

  it("폐지된 재동의 게이트가 남긴 reconsent 이력 항목도 읽어서 이어 붙인다", () => {
    const legacy = { version: "2026-12-30", agreed_at: "2026-12-30T00:00:00.000Z", age_band: "14_plus", source: "reconsent" };
    const metadata = buildSignupConsentMetadata(MEMBER_EFFECTIVE, "gate", { ...OLD_METADATA, consent_history: [legacy] });
    expect(metadata.consent_history[0]).toEqual(legacy);
  });

  it("이력 배열이 있으면 이어 붙이고, 모양이 맞지 않는 항목은 버린다", () => {
    const existing = { version: "2026-12-30", agreed_at: "2026-12-22T00:00:00.000Z", age_band: "14_plus", source: "gate" };
    const now = new Date("2027-02-01T00:00:00.000Z");

    const metadata = buildSignupConsentMetadata(now, "gate", {
      ...OLD_METADATA,
      consent_history: [existing, { version: 1 }, "bad", { ...existing, source: "hacked" }],
    });

    expect(metadata.consent_history).toEqual([
      existing,
      { version: "2026-12-30", agreed_at: now.toISOString(), age_band: "14_plus", source: "gate" },
    ]);
  });

  it("이전 동의 기록이 없으면 이력은 새 항목 하나다", () => {
    const metadata = buildSignupConsentMetadata(new Date("2026-12-22T00:00:00.000Z"), "gate", { nickname: "새싹" });
    expect(metadata.consent_history).toHaveLength(1);
    expect(metadata.consent_history[0]?.source).toBe("gate");
  });

  it("hasSignupConsent는 세 키가 모두 비어 있지 않은 문자열일 때만 true다(버전은 보지 않는다)", () => {
    const full = buildSignupConsentMetadata(new Date("2026-10-26T00:00:00.000Z"));

    expect(hasSignupConsent(userWith({ ...full }))).toBe(true);
    expect(hasSignupConsent(userWith(OLD_METADATA))).toBe(true);
    expect(hasSignupConsent(null)).toBe(false);
    expect(hasSignupConsent(userWith({}))).toBe(false);
    expect(hasSignupConsent(userWith({ ...full, terms_agreed_at: undefined }))).toBe(false);
    expect(hasSignupConsent(userWith({ ...full, privacy_agreed_at: "  " }))).toBe(false);
    expect(hasSignupConsent(userWith({ ...full, age14_confirmed_at: 123 }))).toBe(false);
    expect(hasSignupConsent(userWith({ consent_policy_version: full.consent_policy_version }))).toBe(false);
  });

  it.each([
    ["2026-10-26(초기 배포분)", "2026-10-26"],
    ["2026-10-29(개정 전)", "2026-10-29"],
    ["2026-12-30(개정본)", "2026-12-30"],
  ])("완전한 동의 기록(%s)이면 시각과 관계없이 게이트가 없다(일괄 재동의 폐지)", (_label, version) => {
    const user = userWith({ ...OLD_METADATA, consent_policy_version: version });

    expect(isSignupConsentCurrent(user)).toBe(true);
    expect(needsConsentGate(user)).toBe(false);
  });

  it("동의 기록이 없거나 버전을 읽을 수 없으면 최초 동의 게이트가 필요하다", () => {
    expect(needsConsentGate(userWith({ nickname: "새싹" }))).toBe(true);
    expect(needsConsentGate(null)).toBe(true);
    expect(needsConsentGate(userWith({ ...OLD_METADATA, consent_policy_version: undefined }))).toBe(true);
    expect(needsConsentGate(userWith({ ...OLD_METADATA, consent_policy_version: "latest" }))).toBe(true);
  });

  it("hasAgreedToLatestConsent는 시각과 무관하게 2026-12-30 버전 동의만 참이다(고지 팝업 숨김, D16)", () => {
    expect(hasAgreedToLatestConsent(userWith(buildSignupConsentMetadata(CUTOVER)))).toBe(true);
    expect(hasAgreedToLatestConsent(userWith(buildSignupConsentMetadata(ONE_SECOND_BEFORE)))).toBe(false);
    expect(hasAgreedToLatestConsent(userWith(OLD_METADATA))).toBe(false);
    expect(hasAgreedToLatestConsent(userWith({ ...OLD_METADATA, consent_policy_version: "2026-10-26" }))).toBe(false);
    expect(hasAgreedToLatestConsent(userWith({ consent_policy_version: "2026-12-30" }))).toBe(false);
    expect(hasAgreedToLatestConsent(null)).toBe(false);
  });

  it("isConsentComplete(구버전)는 만 14세 이상과 두 항목이 모두 있어야 true다", () => {
    const off = { overseasStorage: false, overseasAi: false };
    expect(isConsentComplete({ ageBand: "14_plus", terms: true, privacy: true, ...off }, "2026-10-29")).toBe(true);
    expect(isConsentComplete({ ageBand: "under_14", terms: true, privacy: true, ...off }, "2026-10-29")).toBe(false);
    expect(isConsentComplete({ ageBand: null, terms: true, privacy: true, ...off }, "2026-10-29")).toBe(false);
    expect(isConsentComplete({ ageBand: "14_plus", terms: true, privacy: false, ...off }, "2026-10-29")).toBe(false);
  });

  it("isConsentComplete(개정본)는 해외 서버 저장(필수)까지 있어야 true, AI 처리(선택)는 보지 않는다", () => {
    const base = { ageBand: "14_plus" as const, terms: true, privacy: true };
    expect(isConsentComplete({ ...base, overseasStorage: true, overseasAi: false }, "2026-12-30")).toBe(true);
    expect(isConsentComplete({ ...base, overseasStorage: true, overseasAi: true }, "2026-12-30")).toBe(true);
    expect(isConsentComplete({ ...base, overseasStorage: false, overseasAi: true }, "2026-12-30")).toBe(false);
    expect(isConsentComplete({ ...base, privacy: false, overseasStorage: true, overseasAi: true }, "2026-12-30")).toBe(false);
  });

  it("buildSignupConsentMetadata: 개정본 + AI 선택값이면 S02 키를 넣고, 구버전이면 넣지 않는다", () => {
    const now = new Date("2026-12-30T01:00:00.000Z");
    const revised = buildSignupConsentMetadata(now, "register", undefined, "2026-12-30", "decline");
    expect(revised).toMatchObject({
      overseas_storage_agreed_at: now.toISOString(),
      overseas_ai_processing: "decline",
      overseas_document_version: "overseas-transfer-2026-12",
      privacy_agreed_at: now.toISOString(),
      consent_policy_version: "2026-12-30",
    });
    const old = buildSignupConsentMetadata(now, "register", undefined, "2026-10-29", "agree");
    expect(old).not.toHaveProperty("overseas_storage_agreed_at");
    expect(old).not.toHaveProperty("overseas_ai_processing");
    // 선택값을 넘기지 않으면(기존 호출부) 개정본이어도 넣지 않는다.
    expect(buildSignupConsentMetadata(now, "register", undefined, "2026-12-30")).not.toHaveProperty("overseas_ai_processing");
  });
});
