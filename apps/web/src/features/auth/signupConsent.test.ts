import type { User } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import {
  buildSignupConsentMetadata,
  consentGateModeFor,
  CONSENT_POLICY_VERSION,
  hasAgreedToLatestConsent,
  hasSignupConsent,
  isConsentComplete,
  isSignupConsentCurrent,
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
/** 2026-12-30 00:00:00 KST와 그 1초 전. */
const CUTOVER = new Date("2026-12-30T00:00:00+09:00");
const ONE_SECOND_BEFORE = new Date("2026-12-29T23:59:59+09:00");

describe("signupConsent", () => {
  it("정책 버전은 2026-12-30이다(12/22 배포 뒤 동의자는 재동의 대상이 아니다)", () => {
    expect(CONSENT_POLICY_VERSION).toBe("2026-12-30");
  });

  it("buildSignupConsentMetadata는 세 일시를 같은 ISO 시각으로, 버전·연령 구분·이력과 함께 만든다", () => {
    const now = new Date("2026-12-22T01:02:03.000Z");

    expect(buildSignupConsentMetadata(now)).toEqual({
      age14_confirmed_at: "2026-12-22T01:02:03.000Z",
      terms_agreed_at: "2026-12-22T01:02:03.000Z",
      privacy_agreed_at: "2026-12-22T01:02:03.000Z",
      consent_policy_version: "2026-12-30",
      age_band: "14_plus",
      consent_history: [
        { version: "2026-12-30", agreed_at: "2026-12-22T01:02:03.000Z", age_band: "14_plus", source: "register" },
      ],
    });
  });

  it("이력이 없는 기존 사용자의 첫 재동의는 기존 필드를 migrated 첫 항목으로 옮긴 뒤 새 항목을 더한다", () => {
    const now = new Date("2026-12-30T01:00:00.000Z");

    const metadata = buildSignupConsentMetadata(now, "reconsent", OLD_METADATA);

    expect(metadata.consent_history).toEqual([
      { version: "2026-10-29", agreed_at: OLD_AT, age_band: "14_plus", source: "migrated" },
      { version: "2026-12-30", agreed_at: now.toISOString(), age_band: "14_plus", source: "reconsent" },
    ]);
    expect(metadata.age14_confirmed_at).toBe(now.toISOString());
    expect(metadata.consent_policy_version).toBe("2026-12-30");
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

  it("isSignupConsentCurrent·consentGateModeFor는 시행 시각을 경계로 구버전 사용자를 재동의로 보낸다", () => {
    const oldUser = userWith(OLD_METADATA);
    const newUser = userWith(buildSignupConsentMetadata(new Date("2026-12-22T00:00:00.000Z")));

    expect(isSignupConsentCurrent(oldUser, ONE_SECOND_BEFORE)).toBe(true);
    expect(consentGateModeFor(oldUser, ONE_SECOND_BEFORE)).toBeNull();
    expect(isSignupConsentCurrent(oldUser, CUTOVER)).toBe(false);
    expect(consentGateModeFor(oldUser, CUTOVER)).toBe("reconsent");

    expect(consentGateModeFor(newUser, ONE_SECOND_BEFORE)).toBeNull();
    expect(consentGateModeFor(newUser, CUTOVER)).toBeNull();

    expect(consentGateModeFor(userWith({ nickname: "새싹" }), ONE_SECOND_BEFORE)).toBe("initial");
    expect(consentGateModeFor(userWith({ nickname: "새싹" }), CUTOVER)).toBe("initial");
    expect(consentGateModeFor(null, CUTOVER)).toBe("initial");
  });

  it("2026-10-26 버전 사용자는 12/29 23:59:59 KST에 게이트 없음, 12/30 00:00:00 KST부터 재동의", () => {
    const earliest = userWith({ ...OLD_METADATA, consent_policy_version: "2026-10-26" });

    expect(isSignupConsentCurrent(earliest, ONE_SECOND_BEFORE)).toBe(true);
    expect(consentGateModeFor(earliest, ONE_SECOND_BEFORE)).toBeNull();
    expect(isSignupConsentCurrent(earliest, CUTOVER)).toBe(false);
    expect(consentGateModeFor(earliest, CUTOVER)).toBe("reconsent");
    // 고지 팝업 숨김은 계속 "2026-12-30에 동의했는가"다.
    expect(hasAgreedToLatestConsent(earliest)).toBe(false);
  });

  it("hasAgreedToLatestConsent는 시각과 무관하게 2026-12-30 버전 동의만 참이다(고지 팝업 숨김, D16)", () => {
    expect(hasAgreedToLatestConsent(userWith(buildSignupConsentMetadata()))).toBe(true);
    expect(hasAgreedToLatestConsent(userWith(OLD_METADATA))).toBe(false);
    expect(hasAgreedToLatestConsent(userWith({ consent_policy_version: "2026-12-30" }))).toBe(false);
    expect(hasAgreedToLatestConsent(null)).toBe(false);
  });

  it("isConsentComplete는 만 14세 이상과 두 항목이 모두 있어야 true다", () => {
    expect(isConsentComplete({ ageBand: "14_plus", terms: true, privacy: true })).toBe(true);
    expect(isConsentComplete({ ageBand: "under_14", terms: true, privacy: true })).toBe(false);
    expect(isConsentComplete({ ageBand: null, terms: true, privacy: true })).toBe(false);
    expect(isConsentComplete({ ageBand: "14_plus", terms: true, privacy: false })).toBe(false);
  });
});
