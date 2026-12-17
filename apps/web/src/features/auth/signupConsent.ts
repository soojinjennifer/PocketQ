import type { User } from "@supabase/supabase-js";
import { hasConsentedToVersion, hasSignupConsentMetadata, isConsentCurrent } from "validation";

/**
 * 가입 동의 정책 버전(D3). 지금 제출하는 동의에 기록되는 버전이다. 12/22 배포에서 `"2026-12-30"`으로 올렸다(AUTH-12,
 * `docs/prd/L1_AUTH.md` §4.1) — 이 배포 뒤 동의한 사용자는 2026-12-30 00:00 KST 시행 뒤에도 재동의 게이트를 보지 않는다.
 * 게이트가 요구하는 버전은 시각으로 정한다(`validation`의 `requiredConsentVersion`).
 */
export const CONSENT_POLICY_VERSION = "2026-12-30";

/** 가입 연령 구분(L1_AUTH §2). 화면은 기본 선택 없이 둘 중 하나를 고르게 한다. */
export type AgeBand = "14_plus" | "under_14";

/**
 * 동의 이력 항목의 출처(L1_AUTH §4.1). `migrated`는 이력 배열이 생기기 전의 기존 필드 값을 첫 재동의 때 옮긴 항목이다 —
 * 가입 폼에서 했는지 게이트에서 했는지 알 수 없어 따로 표시한다.
 */
export type ConsentSource = "register" | "gate" | "reconsent" | "migrated";

/** `user_metadata.consent_history`의 한 항목(L1_AUTH §4.1, D8). */
export interface ConsentHistoryEntry {
  version: string;
  agreed_at: string;
  age_band: AgeBand;
  source: ConsentSource;
}

export interface SignupConsentMetadata {
  age14_confirmed_at: string;
  terms_agreed_at: string;
  privacy_agreed_at: string;
  consent_policy_version: string;
  /** 만 14세 이상만 저장한다(1/15 AUTH-13 전에는 `under_14`를 저장하지 않는다). */
  age_band: "14_plus";
  /** 덮어쓰지 않고 쌓는 동의 이력. `updateUser`는 최상위 키를 통째로 바꾸므로 이전 항목을 함께 보낸다. */
  consent_history: ConsentHistoryEntry[];
}

/** 동의 화면(게이트·회원가입)이 공유하는 선택 상태. 연령은 기본 선택 없음(`null`). */
export interface ConsentState {
  ageBand: AgeBand | null;
  terms: boolean;
  privacy: boolean;
}

export const EMPTY_CONSENT_STATE: ConsentState = { ageBand: null, terms: false, privacy: false };

/** 만 14세 이상을 고르고 두 항목을 모두 선택했는지. 전체 동의 체크박스는 두지 않는다(D10). */
export function isConsentComplete(state: ConsentState): boolean {
  return state.ageBand === "14_plus" && state.terms && state.privacy;
}

/** PRD AUTH-11 — 세 동의 일시 키가 모두 비어 있지 않은 문자열이면 동의 기록이 있다고 본다(서버와 같은 규칙). 버전은 보지 않는다. */
export function hasSignupConsent(user: User | null): boolean {
  return hasSignupConsentMetadata(user?.user_metadata);
}

/** AUTH-12 — 판정 시각에 필요한 버전 이상으로 동의했는지(서버 `DELETE /api/account/unconsented`와 같은 규칙). */
export function isSignupConsentCurrent(user: User | null, now: Date): boolean {
  return isConsentCurrent(user?.user_metadata, now);
}

/**
 * 지금 받는 최신 정책 버전(`CONSENT_POLICY_VERSION`)에 이미 동의했는지. 시각과 무관하다 — 시행 전이라도 개정본에 동의한 사용자는
 * 고지 팝업을 볼 필요가 없다(NOTICE-1 D16). page가 이 값을 `useLegalNotice`에 넘긴다.
 */
export function hasAgreedToLatestConsent(user: User | null): boolean {
  return hasConsentedToVersion(user?.user_metadata, CONSENT_POLICY_VERSION);
}

/** 게이트 모드(L1_AUTH §3): 기록 없음 → `initial`, 기록은 있으나 구버전 → `reconsent`. */
export type ConsentGateMode = "initial" | "reconsent";

/** 판정 시각에 보여줄 게이트. 동의가 유효하면 `null`(게이트 없음). */
export function consentGateModeFor(user: User | null, now: Date): ConsentGateMode | null {
  if (isSignupConsentCurrent(user, now)) {
    return null;
  }
  return hasSignupConsent(user) ? "reconsent" : "initial";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

const CONSENT_SOURCES: readonly ConsentSource[] = ["register", "gate", "reconsent", "migrated"];
const AGE_BANDS: readonly AgeBand[] = ["14_plus", "under_14"];

function isConsentHistoryEntry(value: unknown): value is ConsentHistoryEntry {
  return (
    isRecord(value) &&
    typeof value["version"] === "string" &&
    typeof value["agreed_at"] === "string" &&
    AGE_BANDS.some((band) => band === value["age_band"]) &&
    CONSENT_SOURCES.some((source) => source === value["source"])
  );
}

/**
 * 이전 메타데이터에서 이어 갈 이력. 이력 배열이 있으면 모양이 맞는 항목만 남긴다. 배열이 없고 이전 동의 기록(세 일시)이 있으면
 * 그 값을 `migrated` 첫 항목으로 옮긴다(L1_AUTH §4.1 — 기존 사용자의 첫 재동의).
 */
function previousConsentHistory(previousMetadata: unknown): ConsentHistoryEntry[] {
  if (!isRecord(previousMetadata)) {
    return [];
  }
  const history = previousMetadata["consent_history"];
  if (Array.isArray(history)) {
    return history.filter(isConsentHistoryEntry);
  }
  if (!hasSignupConsentMetadata(previousMetadata)) {
    return [];
  }
  const version = previousMetadata["consent_policy_version"];
  const agreedAt = previousMetadata["terms_agreed_at"];
  return [
    {
      version: typeof version === "string" ? version : "",
      agreed_at: typeof agreedAt === "string" ? agreedAt : "",
      age_band: "14_plus",
      source: "migrated",
    },
  ];
}

/**
 * 제출 1회분의 동의 메타데이터. 세 일시는 같은 ISO 시각을 공유한다(D3). 이전 기록은 덮어쓰지 않고 `consent_history`에 남긴다
 * (기존 최상위 필드는 최신 동의로 갱신한다, L1_AUTH §4.1).
 *
 * @param now 동의 시각
 * @param source 어디서 동의했는지
 * @param previousMetadata 저장 전 `user_metadata`(이력을 이어 붙이려고 읽는다). 회원가입처럼 이전 기록이 없으면 생략.
 */
export function buildSignupConsentMetadata(
  now: Date = new Date(),
  source: Exclude<ConsentSource, "migrated"> = "register",
  previousMetadata?: unknown,
): SignupConsentMetadata {
  const timestamp = now.toISOString();
  return {
    age14_confirmed_at: timestamp,
    terms_agreed_at: timestamp,
    privacy_agreed_at: timestamp,
    consent_policy_version: CONSENT_POLICY_VERSION,
    age_band: "14_plus",
    consent_history: [
      ...previousConsentHistory(previousMetadata),
      { version: CONSENT_POLICY_VERSION, agreed_at: timestamp, age_band: "14_plus", source },
    ],
  };
}
