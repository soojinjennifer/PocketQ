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
 * 약관 v1.2·개인정보처리방침 v1.1 시행 시각(2026-12-30 00:00 KST = 2026-12-29T15:00:00Z, AUTH-12 D9).
 * 이 시각부터 필요한 동의 버전이 `CONSENT_VERSION_FROM_CUTOVER`로 바뀐다.
 */
export const CONSENT_CUTOVER_AT = "2026-12-29T15:00:00.000Z";

/** 시행 시각 전에 필요한 동의 버전(약관 v1.1·방침 v1.0). */
export const CONSENT_VERSION_BEFORE_CUTOVER = "2026-10-29";

/** 시행 시각부터 필요한 동의 버전(약관 v1.2·방침 v1.1). */
export const CONSENT_VERSION_FROM_CUTOVER = "2026-12-30";

const CONSENT_CUTOVER_MS = Date.parse(CONSENT_CUTOVER_AT);
const CONSENT_VERSION_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * 세 동의 일시 키가 모두 비어 있지 않은 문자열이면 "동의 기록 있음"으로 본다. 버전은 보지 않는다 — 버전까지 따지는 판정은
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
 * 판정 시각에 필요한 동의 버전. 시행 시각 직전(2026-12-29 23:59:59.999 KST)까지 `"2026-10-29"`, 시행 시각부터 `"2026-12-30"`.
 * 시각을 읽을 수 없으면(Invalid Date) 더 엄격한 쪽(시행 후 버전)을 돌려준다. 시행 전 `isConsentCurrent`는 이 값과 버전을
 * 비교하지 않는다(기존 동작 유지) — 비교는 시행 시각부터다.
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
 * 판정 시각 기준으로 동의가 유효한지(AUTH-12). 거짓이면 웹은 게이트(기록 없음 → 최초, 기록 있음 → 재동의)를 보여주고,
 * 서버는 자가 삭제를 허용한다.
 *
 * - 시행 시각 전: 동의 기록(세 일시)과 읽을 수 있는 버전(`YYYY-MM-DD`)이 있으면 버전 값과 관계없이 참
 *   (버전이 없거나 깨진 기록은 거짓 — 모든 쓰기 경로가 버전을 저장해 실사용자 해당 없음)
 *   (`2026-10-26` 초기 배포분 포함). 12/22 배포가 누구도 새로 막지 않게 한다(오너 결정 2026-12-18).
 * - 시행 시각부터: 저장된 버전이 `requiredConsentVersion(now)`(`2026-12-30`)보다 이전이 아니어야 참.
 */
export function isConsentCurrent(metadata: unknown, now: Date): boolean {
  if (now.getTime() < CONSENT_CUTOVER_MS) {
    return hasSignupConsentMetadata(metadata) && consentPolicyVersionOf(metadata) !== null;
  }
  return hasConsentedToVersion(metadata, requiredConsentVersion(now));
}
