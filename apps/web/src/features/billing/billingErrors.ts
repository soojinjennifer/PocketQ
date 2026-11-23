import { ApiError } from "../../shared/api/ApiError";
import { isNetworkError } from "../../shared/api/NetworkError";

/** 화면에 보여 줄 오류 문구 — 서버 문구(`ApiError.message`)를 그대로, 연결 실패는 공통 문구. */
export function billingErrorMessage(error: unknown, fallback: string): string {
  if (isNetworkError(error)) return "인터넷 연결을 확인하고 다시 시도해 주세요.";
  if (error instanceof ApiError) return error.message;
  return fallback;
}

/** 서버 판정이 바뀌어 미리보기를 다시 불러와야 하는 오류(화면 단계가 달라진다). */
export function isStepChangingError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.code === "age_declaration_required" ||
      error.code === "guardian_consent_required" ||
      error.code === "already_subscribed" ||
      error.code === "subscription_exists_other_provider" ||
      error.code === "billing_unavailable")
  );
}

/** details의 문자열 값(예: resendAvailableAt). */
export function detailString(error: unknown, key: string): string | null {
  if (!(error instanceof ApiError)) return null;
  const value = error.details?.[key];
  return typeof value === "string" ? value : null;
}
