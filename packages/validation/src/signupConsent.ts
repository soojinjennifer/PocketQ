/**
 * 가입 동의 판정 규칙(PRD AUTH-11·AUTH-12, `docs/prd/L1_AUTH.md` §4.1). 웹 게이트(`features/auth/signupConsent.ts`)와 서버
 * (`DELETE /api/account/unconsented`)가 같은 규칙을 쓰도록 여기 하나만 둔다.
 */

/** 동의 일시를 담는 `user_metadata` 키(snake_case). 세 키가 모두 있어야 동의 완료다. */
export const SIGNUP_CONSENT_TIMESTAMP_KEYS = [
  "age14_confirmed_at",
  "terms_agreed_at",
  "privacy_agreed_at",
] as const;

/** 동의 정책 버전을 담는 `user_metadata` 키. 값은 `YYYY-MM-DD` 문자열이다. */
export const CONSENT_POLICY_VERSION_KEY = "consent_policy_version";

/**
 * 약관 v1.2·개인정보처리방침 v1.1 판매·기록 전환 시각(2026-12-30 00:00 KST = 2026-12-29T15:00:00Z).
 * 이 시각은 **새로 기록할** 동의 버전만 바꾼다(`requiredConsentVersion`). 동의 유효 판정(`isConsentCurrent`)에는 쓰지 않는다 —
 * 일괄 재동의를 두지 않는다(`docs/legal/POLICY_2026-12.md` §5, 오너 결정 2026-12-19).
 */
export const CONSENT_CUTOVER_AT = "2026-12-29T15:00:00.000Z";

/** 전환 시각 전에 기록하는 동의 버전(약관 v1.1·방침 v1.0). */
export const CONSENT_VERSION_BEFORE_CUTOVER = "2026-10-29";

/** 전환 시각부터 기록하는 동의 버전(약관 v1.2·방침 v1.1). */
export const CONSENT_VERSION_FROM_CUTOVER = "2026-12-30";

const CONSENT_CUTOVER_MS = Date.parse(CONSENT_CUTOVER_AT);
const CONSENT_VERSION_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * 세 동의 일시 키가 모두 비어 있지 않은 문자열이면 "동의 기록 있음"으로 본다. 버전은 보지 않는다 — 버전 모양까지 보는 판정은
 * `isConsentCurrent`다. 버전만 있는 메타데이터는 동의 기록 없음이다.
 */
export function hasSignupConsentMetadata(metadata: unknown): boolean {
  if (!isRecord(metadata)) {
    return false;
  }
  return SIGNUP_CONSENT_TIMESTAMP_KEYS.every((key) => {
    const value = metadata[key];
    return typeof value === "string" && value.trim().length > 0;
  });
}

/**
 * 시각 `now`에 새로 제출하는 동의에 **기록할** 버전. 전환 시각 직전(2026-12-29 23:59:59.999 KST)까지 `"2026-10-29"`, 전환 시각부터
 * `"2026-12-30"`. 시각을 읽을 수 없으면(Invalid Date) 전환 후 버전을 돌려준다. 기존 동의의 유효 판정에는 쓰지 않는다.
 */
export function requiredConsentVersion(now: Date): string {
  return now.getTime() < CONSENT_CUTOVER_MS ? CONSENT_VERSION_BEFORE_CUTOVER : CONSENT_VERSION_FROM_CUTOVER;
}

/** `user_metadata`에 저장된 동의 버전. 없거나 `YYYY-MM-DD` 모양이 아니면 `null`. */
export function consentPolicyVersionOf(metadata: unknown): string | null {
  if (!isRecord(metadata)) {
    return null;
  }
  const value = metadata[CONSENT_POLICY_VERSION_KEY];
  return typeof value === "string" && CONSENT_VERSION_PATTERN.test(value) ? value : null;
}

/**
 * 동의 기록(세 일시)이 있고 저장된 버전이 `version`보다 이전이 아니면 참. 버전은 `YYYY-MM-DD` 문자열 비교다.
 * 고지 팝업 숨김(NOTICE-1 D16)처럼 "특정 버전에 동의했는가"를 볼 때 쓴다.
 */
export function hasConsentedToVersion(metadata: unknown, version: string): boolean {
  if (!hasSignupConsentMetadata(metadata)) {
    return false;
  }
  const stored = consentPolicyVersionOf(metadata);
  return stored !== null && stored >= version;
}

/**
 * 가입 동의 기록이 완전한지(AUTH-11). 세 동의 일시와 읽을 수 있는 버전(`YYYY-MM-DD`)이 있으면 버전 값·판정 시각과 관계없이 참이다.
 * 거짓이면 웹은 최초 동의 게이트를 보여주고, 서버(`DELETE /api/account/unconsented`)는 자가 삭제를 허용한다.
 *
 * 개정 시행 시각이 지나도 구버전 동의자를 막지 않는다(일괄 재동의 폐지, `docs/legal/POLICY_2026-12.md` §5) — 기존 회원의 중요한
 * 일반 약관 변경은 2027-01-22부터 고지로 적용하고, 거부해도 기존 권리를 즉시 없애지 않는다.
 */
export function isConsentCurrent(metadata: unknown): boolean {
  return hasSignupConsentMetadata(metadata) && consentPolicyVersionOf(metadata) !== null;
}
