import type { ErrorCode } from "shared-types";
import { ApiError } from "./ApiError";
import { isNetworkError } from "./NetworkError";

/**
 * 풀이 화면 AI 요청(recognize·work-lines·diagnose·solve·resume·chat) 실패를 화면이 분기할 단위로 줄인 값.
 * - `overseas_consent_required`: AI 처리·해외 서버 저장 국외 이전 동의를 철회·거부해 AI를 쓸 수 없음(403, 정책 2026-12 P1b)
 *   → "해외 서버 이용 동의 필요" 팝업. 서버가 이용 권한(402)보다 먼저 판정하므로 화면도 402보다 먼저 본다.
 * - `subscription_required`: 무료 이용이 끝나 새 AI 요청을 처리할 수 없음(402, L1_BILLING §3.4) → 결제 유도 팝업.
 * - `rate_limited`: 요청 한도 초과(429) → 기존 오류 팝업 제목 + 서버 문구.
 * - `connection`: 서버에 도달하지 못함(`NetworkError`).
 * - `other`: 그 밖의 모든 실패(기존 고정 문구 그대로).
 */
export type AiErrorKind = "overseas_consent_required" | "subscription_required" | "rate_limited" | "connection" | "other";

/** 서버 오류 코드(응답 본문·SSE `error` 이벤트의 `code`) → `AiErrorKind`. */
export function aiErrorKindFromCode(code: ErrorCode): AiErrorKind {
  if (code === "overseas_consent_required") return "overseas_consent_required";
  if (code === "subscription_required") return "subscription_required";
  if (code === "rate_limited") return "rate_limited";
  return "other";
}

/** 훅의 `catch`에서 받은 오류 → `AiErrorKind`. 연결 오류 판정은 기존 `isNetworkError`를 그대로 쓴다. */
export function toAiErrorKind(error: unknown): AiErrorKind {
  if (error instanceof ApiError) return aiErrorKindFromCode(error.code);
  if (isNetworkError(error)) return "connection";
  return "other";
}
