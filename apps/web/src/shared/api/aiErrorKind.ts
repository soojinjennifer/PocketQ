import type { ErrorCode } from "shared-types";
import { ApiError } from "./ApiError";
import { isNetworkError } from "./NetworkError";

/**
 * 풀이 화면 AI 요청(recognize·work-lines·diagnose·solve·resume·chat) 실패를 화면이 분기할 단위로 줄인 값.
 * - `overseas_consent_required`: AI 처리·해외 서버 저장 국외 이전 동의를 철회·거부해 AI를 쓸 수 없음(403, 정책 2026-12 P1b)
 *   → "해외 서버 이용 동의 필요" 팝업. 서버가 이용 권한(402)보다 먼저 판정하므로 화면도 402보다 먼저 본다.
 * - `subscription_required`: 무료 이용이 끝나 새 AI 요청을 처리할 수 없음(402, L1_BILLING §3.4) → 결제 유도 팝업.
 * - `credits_exhausted`: 같은 402인데 `details.reason === "credits_exhausted"`(크레딧 스위치가 켜져 있고 잔액이 문제당 차감액보다
 *   적음, 선불 크레딧 C1) → 결제 유도 팝업의 "크레딧이 부족해요"(BILL-12D) 형태. 두 값을 함께 볼 때는 `isPaywallErrorKind`를 쓴다.
 * - `rate_limited`: 요청 한도 초과(429) → 기존 오류 팝업 제목 + 서버 문구.
 * - `connection`: 서버에 도달하지 못함(`NetworkError`).
 * - `other`: 그 밖의 모든 실패(기존 고정 문구 그대로).
 */
export type AiErrorKind =
  | "overseas_consent_required"
  | "subscription_required"
  | "credits_exhausted"
  | "rate_limited"
  | "connection"
  | "other";

/** 402 결제 유도 팝업을 띄울 종류(`subscription_required`·`credits_exhausted`). */
export function isPaywallErrorKind(kind: AiErrorKind | null | undefined): boolean {
  return kind === "subscription_required" || kind === "credits_exhausted";
}

/**
 * 서버 오류 코드(응답 본문·SSE `error` 이벤트의 `code`) → `AiErrorKind`. 코드만 보므로 `credits_exhausted`는 나오지 않는다 —
 * 402는 스트림을 열기 전 JSON 응답이라 `toAiErrorKind`(details 포함)를 거친다.
 */
export function aiErrorKindFromCode(code: ErrorCode): AiErrorKind {
  if (code === "overseas_consent_required") return "overseas_consent_required";
  if (code === "subscription_required") return "subscription_required";
  if (code === "rate_limited") return "rate_limited";
  return "other";
}

/** 훅의 `catch`에서 받은 오류 → `AiErrorKind`. 연결 오류 판정은 기존 `isNetworkError`를 그대로 쓴다. */
export function toAiErrorKind(error: unknown): AiErrorKind {
  if (error instanceof ApiError) {
    if (error.code === "subscription_required" && error.details?.reason === "credits_exhausted") return "credits_exhausted";
    return aiErrorKindFromCode(error.code);
  }
  if (isNetworkError(error)) return "connection";
  return "other";
}
