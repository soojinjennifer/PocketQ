import { OVERSEAS_AI_CHOICES, type OverseasAiChoice } from "validation";
import { isRevisedConsentVersion } from "./signupConsent";

/**
 * 소셜 가입 전에 받은 동의(A안, 오너 결정 D-11 — `/register`·랜딩 "시작하기"의 소셜 버튼 앞에서 약관·수집이용·국외 이전 동의).
 * 소셜 가입은 OAuth 복귀 순간 계정이 먼저 만들어지므로, 동의 내용을 이 탭의 `sessionStorage`에 잠시 두었다가 복귀 뒤 가입 동의 게이트가
 * 동의 기록이 없는 계정(새 계정)에만 `user_metadata`로 저장한다. 이미 동의 기록이 있는 계정(기존 회원이 "시작하기"를 누른 경우)에는
 * 쓰지 않고 지운다(기존 메타 덮어쓰기 금지, X-16).
 *
 * 개정본(2026-12-30~)에서만 쓴다. 저장 뒤 `PENDING_SIGNUP_CONSENT_TTL_MS`가 지나면 버린다 — 오래된 동의를 다른 날 다른 계정에 붙이지 않는다.
 */
export interface PendingSignupConsent {
  /** 화면이 보여 준(그래서 기록할) 정책 버전. */
  policyVersion: string;
  /** 사용자가 동의한 시각(ISO). 기록할 동의 일시다. */
  agreedAt: string;
  /** AI 처리(선택) 선택값. */
  overseasAi: OverseasAiChoice;
}

const STORAGE_KEY = "pocketq.pendingSignupConsent";

/** OAuth 왕복(공급자 로그인·동의 화면 포함)을 넉넉히 덮는 보관 시간. */
export const PENDING_SIGNUP_CONSENT_TTL_MS = 30 * 60 * 1000;

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

export function savePendingSignupConsent(pending: PendingSignupConsent): void {
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify(pending));
  } catch {
    // 저장소를 쓸 수 없으면(사생활 보호 모드 등) 복귀 뒤 게이트가 다시 묻는다.
  }
}

export function clearPendingSignupConsent(): void {
  try {
    storage()?.removeItem(STORAGE_KEY);
  } catch {
    // 무시한다.
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** 저장된 사전 동의. 없거나, 모양이 틀리거나, 구버전이거나, 보관 시간이 지났으면 지우고 null. */
export function readPendingSignupConsent(now: Date = new Date()): PendingSignupConsent | null {
  let raw: string | null = null;
  try {
    raw = storage()?.getItem(STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
  if (raw === null) return null;
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  const policyVersion = isRecord(parsed) ? parsed["policyVersion"] : undefined;
  const agreedAt = isRecord(parsed) ? parsed["agreedAt"] : undefined;
  const overseasAi = OVERSEAS_AI_CHOICES.find(
    (choice) => isRecord(parsed) && choice === parsed["overseasAi"],
  );
  const agreedMs = typeof agreedAt === "string" ? Date.parse(agreedAt) : Number.NaN;
  const valid =
    typeof policyVersion === "string" &&
    isRevisedConsentVersion(policyVersion) &&
    typeof agreedAt === "string" &&
    Number.isFinite(agreedMs) &&
    overseasAi !== undefined &&
    now.getTime() - agreedMs <= PENDING_SIGNUP_CONSENT_TTL_MS &&
    agreedMs <= now.getTime() + 60_000;
  if (!valid) {
    clearPendingSignupConsent();
    return null;
  }
  return { policyVersion, agreedAt, overseasAi };
}
