import type { User } from "@supabase/supabase-js";
import {
  CONSENT_VERSION_FROM_CUTOVER,
  hasConsentedToVersion,
  hasSignupConsentMetadata,
  isConsentCurrent,
  requiredConsentVersion,
} from "validation";

/**
 * 시각 `now`에 제출하는 가입 동의에 기록할 정책 버전(D3). 2026-12-30 00:00 KST 전에는 현행 약관 v1.1·방침 v1.0(`"2026-10-29"`),
 * 그 시각부터 개정 약관 v1.2·방침 v1.1(`"2026-12-30"`). 12/22~12/29 가입자는 현행본에 동의하므로 `"2026-10-29"`를 기록한다.
 * 기록할 버전만 정하고, 기존 동의의 유효 판정에는 쓰지 않는다(일괄 재동의 폐지, `docs/legal/POLICY_2026-12.md` §5).
 */
export function consentPolicyVersionAt(now: Date): string {
  return requiredConsentVersion(now);
}

/** 개정 약관 v1.2·방침 v1.1에 해당하는 동의 버전인지(화면의 문서 링크·버전 표기 선택용). */
export function isRevisedConsentVersion(policyVersion: string): boolean {
  return policyVersion >= CONSENT_VERSION_FROM_CUTOVER;
}

/** 가입 연령 구분(L1_AUTH §2). 화면은 기본 선택 없이 둘 중 하나를 고르게 한다. */
export type AgeBand = "14_plus" | "under_14";

/**
 * 동의 이력 항목의 출처(L1_AUTH §4.1). `migrated`는 이력 배열이 생기기 전의 기존 필드 값을 새 동의 때 옮긴 항목이다 —
 * 가입 폼에서 했는지 게이트에서 했는지 알 수 없어 따로 표시한다. `reconsent`는 폐지된 재동의 게이트가 남겼을 수 있는 기존 기록을
 * 읽기 위해 남겨 둔다(새로 쓰지 않는다).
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

/**
 * 가입 동의 기록이 완전한지(세 일시 + `YYYY-MM-DD` 버전, 서버 `DELETE /api/account/unconsented`와 같은 규칙). 버전 값·시각과
 * 관계없다 — 개정 시행 뒤에도 구버전 동의자를 게이트로 막지 않는다(일괄 재동의 폐지).
 */
export function isSignupConsentCurrent(user: User | null): boolean {
  return isConsentCurrent(user?.user_metadata);
}

/**
 * 개정 약관 v1.2·방침 v1.1(`"2026-12-30"`) 이상에 이미 동의했는지. 시각과 무관하다 — 개정본에 동의하고 가입한 사용자는 개정 고지
 * 팝업을 볼 필요가 없다(NOTICE-1 D16). page가 이 값을 `useLegalNotice`에 넘긴다.
 */
export function hasAgreedToLatestConsent(user: User | null): boolean {
  return hasConsentedToVersion(user?.user_metadata, CONSENT_VERSION_FROM_CUTOVER);
}

/** 동의 기록이 완전하지 않은 사용자에게 보호 화면 대신 최초 동의 게이트(AUTH-G1)를 보여줄지. */
export function needsConsentGate(user: User | null): boolean {
  return !isSignupConsentCurrent(user);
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
 * 그 값을 `migrated` 첫 항목으로 옮긴다(L1_AUTH §4.1).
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
 * @param policyVersion 기록할 정책 버전. 화면이 보여 준 문서의 버전을 넘긴다(`useConsentPolicyVersion`). 생략하면
 *   `consentPolicyVersionAt(now)`.
 */
export function buildSignupConsentMetadata(
  now: Date = new Date(),
  source: Exclude<ConsentSource, "migrated" | "reconsent"> = "register",
  previousMetadata?: unknown,
  policyVersion: string = consentPolicyVersionAt(now),
): SignupConsentMetadata {
  const timestamp = now.toISOString();
  return {
    age14_confirmed_at: timestamp,
    terms_agreed_at: timestamp,
    privacy_agreed_at: timestamp,
    consent_policy_version: policyVersion,
    age_band: "14_plus",
    consent_history: [
      ...previousConsentHistory(previousMetadata),
      { version: policyVersion, agreed_at: timestamp, age_band: "14_plus", source },
    ],
  };
}
