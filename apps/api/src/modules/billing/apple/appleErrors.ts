import { AppleApiError, AppleVerificationError } from "../../../infrastructure/payments/apple/applePorts";
import type { AppleConfigResult, AppleRuntimeConfig } from "../../../infrastructure/payments/apple/appleConfig";
import { AppError } from "../../../shared/errors/AppError";
import { billingAlert } from "../opsAlert";

/** Apple 서버 기능이 닫혀 있으면 403 `apple_iap_disabled`(사용자·관리자 엔드포인트). */
export function requireAppleConfig(config: AppleConfigResult): AppleRuntimeConfig {
  if (!config.ok) throw new AppError("apple_iap_disabled", "지금은 App Store 결제를 사용할 수 없어요.", 403);
  return config.config;
}

/**
 * Apple 검증·API 오류 → 사용자 응답(계획 §4.3). 서명 실패는 400 `apple_transaction_invalid`(details.reason만),
 * OCSP 네트워크·Apple API 5xx·429·네트워크는 502 `billing_provider_error`(앱은 finish하지 않고 다시 보낸다).
 * 로그에는 이유 코드만 남긴다(서명 문자열·키는 남기지 않는다).
 */
export function toUserError(error: unknown): unknown {
  if (error instanceof AppleVerificationError) {
    if (error.retryable) return new AppError("billing_provider_error", "App Store 확인이 잠시 지연되고 있어요. 잠시 후 다시 시도해 주세요.", 502);
    return new AppError("apple_transaction_invalid", "App Store 거래를 확인할 수 없어요.", 400, { reason: error.reason });
  }
  if (error instanceof AppleApiError) {
    if (error.status === 401 || error.status === 403) billingAlert("apple_api_error", { code: String(error.status), detail: "App Store Server API 인증 실패(키 확인)" });
    else billingAlert("apple_api_error", { code: String(error.status ?? "network") });
    if (error.status === 404) return new AppError("apple_transaction_invalid", "App Store 거래를 확인할 수 없어요.", 400, { reason: "not_found" });
    return new AppError("billing_provider_error", "App Store 확인이 잠시 지연되고 있어요. 잠시 후 다시 시도해 주세요.", 502);
  }
  return error;
}

/** DB·로그용 오류 요약(원문 메시지·서명 문자열 없이 이름과 이유 코드만). */
export function errorSummary(error: unknown): string {
  if (error instanceof AppleVerificationError) return `verification:${error.reason}`;
  if (error instanceof AppleApiError) return `api:${error.status ?? "network"}`;
  if (error instanceof Error) return `${error.name}:${error.message.slice(0, 120)}`;
  return "unknown";
}
