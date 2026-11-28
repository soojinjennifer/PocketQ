import type {
  AgeDeclaration,
  AgeDeclarationResponse,
  CheckoutConfirmRequest,
  CheckoutOutcome,
  CheckoutPreviewResponse,
  CheckoutResult,
  CheckoutRetryRequest,
  CheckoutStartRequest,
  CheckoutStartResponse,
  GuardianConsentCurrentResponse,
  GuardianConsentRequest,
  GuardianConsentRequestResponse,
  GuardianConsentStatus,
} from "shared-types";
import { BILLING_CHARGE_TIMEOUT_MS, BILLING_CHECKOUT_CONFIRM_TIMEOUT_MS, isRecord, requestBillingJson } from "./billingRequest";

const AGE_DECLARATIONS: readonly AgeDeclaration[] = ["adult_19_plus", "minor_under_19"];
const OUTCOMES: readonly CheckoutOutcome[] = [
  "succeeded",
  "payment_failed",
  "processing",
  "auth_failed",
];
const GUARDIAN_STATUSES: readonly GuardianConsentStatus[] = [
  "none",
  "pending",
  "approved",
  "declined",
  "expired",
  "revoked",
];

function includes<T>(list: readonly T[], value: unknown): value is T {
  return (list as readonly unknown[]).includes(value);
}

function isPreview(value: unknown): value is CheckoutPreviewResponse {
  if (!isRecord(value)) return false;
  if (value["available"] === false) return true;
  return (
    value["available"] === true &&
    isRecord(value["plan"]) &&
    typeof value["todayAmount"] === "number" &&
    typeof value["nextBillingDate"] === "string" &&
    typeof value["refundNotice"] === "string" &&
    isRecord(value["freeAccessNotice"])
  );
}

function isAgeDeclarationResponse(value: unknown): value is AgeDeclarationResponse {
  return isRecord(value) && includes(AGE_DECLARATIONS, value["declaration"]);
}

function isGuardianRequestResponse(value: unknown): value is GuardianConsentRequestResponse {
  return isRecord(value) && (value["status"] === "pending" || value["status"] === "approved");
}

function isGuardianCurrent(value: unknown): value is GuardianConsentCurrentResponse {
  return isRecord(value) && includes(GUARDIAN_STATUSES, value["status"]);
}

function isStartResponse(value: unknown): value is CheckoutStartResponse {
  return (
    isRecord(value) &&
    typeof value["checkoutId"] === "string" &&
    typeof value["customerKey"] === "string" &&
    typeof value["clientKey"] === "string" &&
    typeof value["successUrl"] === "string" &&
    typeof value["failUrl"] === "string"
  );
}

function isCheckoutResult(value: unknown): value is CheckoutResult {
  return isRecord(value) && includes(OUTCOMES, value["outcome"]);
}

/** `GET /api/billing/checkout-preview` — 결제가 닫혀 있으면 `{ available: false }`. */
export async function fetchCheckoutPreview(): Promise<CheckoutPreviewResponse> {
  const { data } = await requestBillingJson({
    path: "/api/billing/checkout-preview",
    method: "GET",
    auth: true,
    fallbackMessage: "구독 정보를 불러오지 못했어요.",
    isValid: isPreview,
  });
  return data;
}

/** `POST /api/billing/age-declaration`. 미성년 → 성인 재신고는 409 conflict(Q-O3). */
export async function postAgeDeclaration(
  declaration: AgeDeclaration,
): Promise<AgeDeclarationResponse> {
  const { data } = await requestBillingJson({
    path: "/api/billing/age-declaration",
    method: "POST",
    body: { declaration },
    auth: true,
    fallbackMessage: "연령 정보를 저장하지 못했어요.",
    isValid: isAgeDeclarationResponse,
  });
  return data;
}

/** `POST /api/billing/guardian-consents` — 신규 201 / 승인 재사용 200. 쿨다운 429(details.resendAvailableAt). */
export async function requestGuardianConsent(
  body: GuardianConsentRequest,
): Promise<GuardianConsentRequestResponse> {
  const { data } = await requestBillingJson({
    path: "/api/billing/guardian-consents",
    method: "POST",
    body,
    auth: true,
    fallbackMessage: "보호자 동의 요청을 보내지 못했어요.",
    isValid: isGuardianRequestResponse,
  });
  return data;
}

/** `GET /api/billing/guardian-consents/current` */
export async function fetchGuardianConsentCurrent(): Promise<GuardianConsentCurrentResponse> {
  const { data } = await requestBillingJson({
    path: "/api/billing/guardian-consents/current",
    method: "GET",
    auth: true,
    fallbackMessage: "보호자 동의 상태를 불러오지 못했어요.",
    isValid: isGuardianCurrent,
  });
  return data;
}

/** `POST /api/billing/checkout/start` — 금액은 보내지 않는다(서버가 plans 값으로 계산). */
export async function startCheckout(body: CheckoutStartRequest): Promise<CheckoutStartResponse> {
  const { data } = await requestBillingJson({
    path: "/api/billing/checkout/start",
    method: "POST",
    body,
    auth: true,
    fallbackMessage: "구독 신청을 시작하지 못했어요.",
    isValid: isStartResponse,
  });
  return data;
}

/** `POST /api/billing/checkout/confirm` — 결제 실패는 HTTP 오류가 아니라 `outcome`으로 온다. */
export async function confirmCheckout(body: CheckoutConfirmRequest): Promise<CheckoutResult> {
  const { data } = await requestBillingJson({
    path: "/api/billing/checkout/confirm",
    method: "POST",
    body,
    auth: true,
    fallbackMessage: "결제 결과를 확인하지 못했어요.",
    isValid: isCheckoutResult,
    timeoutMs: BILLING_CHECKOUT_CONFIRM_TIMEOUT_MS,
  });
  return data;
}

/** `POST /api/billing/retry` — `{}`(24시간 안 동의 재사용) 또는 동의 두 개 true. 재동의 필요 시 400(details.consentRequired). */
export async function retryCheckout(body: CheckoutRetryRequest): Promise<CheckoutResult> {
  const { data } = await requestBillingJson({
    path: "/api/billing/retry",
    method: "POST",
    body,
    auth: true,
    fallbackMessage: "결제를 다시 시도하지 못했어요.",
    isValid: isCheckoutResult,
    timeoutMs: BILLING_CHARGE_TIMEOUT_MS,
  });
  return data;
}
