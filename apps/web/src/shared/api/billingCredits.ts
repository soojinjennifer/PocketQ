import type {
  AgeDeclaration,
  AgeDeclarationResponse,
  CreditCheckoutAbortRequest,
  CreditCheckoutAbortResponse,
  CreditCheckoutConfirmRequest,
  CreditCheckoutPreviewResponse,
  CreditCheckoutResult,
  CreditCheckoutStartRequest,
  CreditCheckoutStartResponse,
  CreditConditionsChangedDetails,
  CreditGuardianConsentCurrentResponse,
  CreditGuardianConsentRequest,
  CreditHistoryItem,
  CreditHistoryKind,
  CreditHistoryResponse,
  CreditOrderStatus,
  CreditOrderStatusResponse,
  GuardianConsentRequestResponse,
  GuardianConsentStatus,
} from "shared-types";
import { ApiError } from "./ApiError";
import { BILLING_CHARGE_TIMEOUT_MS, isRecord, requestBillingJson } from "./billingRequest";

/**
 * 선불 크레딧 충전 C2 웹 클라이언트(`docs/API_SPEC.md` "선불 크레딧 C2"). 금액·크레딧·문제 수는 모두 서버 값이고 화면은 그대로
 * 보여 준다. 응답 검사는 화면이 쓰는 필드만 본다.
 */

const ORDER_STATUSES: readonly CreditOrderStatus[] = [
  "pending",
  "confirming",
  "paid",
  "failed",
  "unknown",
  "expired",
  "canceled",
  "partial_canceled",
];

const OUTCOMES: readonly CreditCheckoutResult["outcome"][] = ["succeeded", "processing", "payment_failed"];

function includes<T>(list: readonly T[], value: unknown): value is T {
  return (list as readonly unknown[]).includes(value);
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isBalance(value: unknown): boolean {
  return isRecord(value) && isNumber(value["balance"]) && isNumber(value["paidBalance"]) && isNumber(value["bonusBalance"]);
}

function isPack(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value["id"] === "string" &&
    typeof value["name"] === "string" &&
    isNumber(value["amount"]) &&
    isNumber(value["credits"]) &&
    isNumber(value["bonusCredits"]) &&
    isNumber(value["totalCredits"]) &&
    isNumber(value["problems"])
  );
}

const GUARDIAN_STATUSES: readonly GuardianConsentStatus[] = ["none", "pending", "approved", "declined", "expired", "revoked"];

function isGuardianApproval(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value["packId"] === "string" &&
    typeof value["guardianNameMasked"] === "string" &&
    typeof value["decidedAt"] === "string"
  );
}

function isGuardianCurrent(value: unknown): value is CreditGuardianConsentCurrentResponse {
  return (
    isRecord(value) &&
    includes(GUARDIAN_STATUSES, value["status"]) &&
    Array.isArray(value["approvals"]) &&
    value["approvals"].every(isGuardianApproval)
  );
}

function isGuardianRequestResponse(value: unknown): value is GuardianConsentRequestResponse {
  return isRecord(value) && (value["status"] === "pending" || value["status"] === "approved");
}

function isPreview(value: unknown): value is CreditCheckoutPreviewResponse {
  if (!isRecord(value)) return false;
  if (value["available"] === false) return true;
  const balance = value["balance"];
  const packs = value["packs"];
  const notices = value["notices"];
  return (
    value["available"] === true &&
    isBalance(balance) &&
    isRecord(balance) &&
    isNumber(balance["problems"]) &&
    isNumber(value["creditsPerProblem"]) &&
    isNumber(value["wonPerCredit"]) &&
    Array.isArray(packs) &&
    packs.every(isPack) &&
    Array.isArray(notices) &&
    notices.every((line) => typeof line === "string") &&
    typeof value["creditRefundNotice"] === "string" &&
    typeof value["refundPolicyUrl"] === "string" &&
    (value["noChargeNotice"] === null || typeof value["noChargeNotice"] === "string") &&
    typeof value["termsVersion"] === "string" &&
    typeof value["pricingVersion"] === "string" &&
    (value["guardian"] === undefined || value["guardian"] === null || isGuardianCurrent(value["guardian"]))
  );
}

function isStartResponse(value: unknown): value is CreditCheckoutStartResponse {
  return (
    isRecord(value) &&
    typeof value["orderId"] === "string" &&
    isNumber(value["amount"]) &&
    typeof value["orderName"] === "string" &&
    typeof value["customerKey"] === "string" &&
    typeof value["clientKey"] === "string" &&
    typeof value["successUrl"] === "string" &&
    typeof value["failUrl"] === "string"
  );
}

function isOrderSummary(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value["orderId"] === "string" &&
    isNumber(value["amount"]) &&
    isNumber(value["credits"]) &&
    isNumber(value["bonusCredits"])
  );
}

function isCheckoutResult(value: unknown): value is CreditCheckoutResult {
  if (!isRecord(value) || !includes(OUTCOMES, value["outcome"])) return false;
  if (value["outcome"] === "succeeded") return isOrderSummary(value["order"]) && isBalance(value["balance"]);
  if (value["outcome"] === "payment_failed") {
    const failure = value["failure"];
    return isRecord(failure) && typeof failure["message"] === "string";
  }
  return true;
}

function isAbortResponse(value: unknown): value is CreditCheckoutAbortResponse {
  return isRecord(value) && typeof value["orderId"] === "string" && includes(ORDER_STATUSES, value["status"]);
}

function isOrderStatus(value: unknown): value is CreditOrderStatusResponse {
  return (
    isRecord(value) &&
    typeof value["orderId"] === "string" &&
    includes(ORDER_STATUSES, value["status"]) &&
    isNumber(value["amount"]) &&
    isNumber(value["credits"]) &&
    isNumber(value["bonusCredits"]) &&
    (value["outcome"] === undefined || includes(OUTCOMES, value["outcome"])) &&
    (value["balance"] === undefined || isBalance(value["balance"]))
  );
}

function isAgeDeclarationResponse(value: unknown): value is AgeDeclarationResponse {
  return (
    isRecord(value) &&
    (value["declaration"] === "adult_19_plus" || value["declaration"] === "minor_under_19")
  );
}

/**
 * `POST /api/billing/credits/age-declaration` — 충전 화면의 나이 신고. 충전이 닫혀 있으면 403 `credits_disabled`,
 * 미성년 → 성인 재신고는 409 conflict. 구독용 `/api/billing/age-declaration`은 구독 판매가 열려 있어야 해서 쓰지 않는다.
 */
export async function postCreditAgeDeclaration(declaration: AgeDeclaration): Promise<AgeDeclarationResponse> {
  const { data } = await requestBillingJson({
    path: "/api/billing/credits/age-declaration",
    method: "POST",
    body: { declaration },
    auth: true,
    fallbackMessage: "연령 정보를 저장하지 못했어요.",
    isValid: isAgeDeclarationResponse,
  });
  return data;
}

/** `GET /api/billing/credits/checkout-preview` — 충전이 닫혀 있으면 `{ available: false }`. */
export async function fetchCreditCheckoutPreview(): Promise<CreditCheckoutPreviewResponse> {
  const { data } = await requestBillingJson({
    path: "/api/billing/credits/checkout-preview",
    method: "GET",
    auth: true,
    fallbackMessage: "충전 정보를 불러오지 못했어요.",
    isValid: isPreview,
  });
  return data;
}

/** `POST /api/billing/credits/guardian-consents` — 고른 충전권 1건의 보호자 동의 요청(만 19세 미만). 금액은 보내지 않는다. */
export async function requestCreditGuardianConsent(body: CreditGuardianConsentRequest): Promise<GuardianConsentRequestResponse> {
  const { data } = await requestBillingJson({
    path: "/api/billing/credits/guardian-consents",
    method: "POST",
    body,
    auth: true,
    fallbackMessage: "보호자 동의 요청을 보내지 못했어요.",
    isValid: isGuardianRequestResponse,
  });
  return data;
}

/** `GET /api/billing/credits/guardian-consents/current` — 가장 최근 요청 상태와 충전권별로 쓸 수 있는 동의. */
export async function fetchCreditGuardianCurrent(): Promise<CreditGuardianConsentCurrentResponse> {
  const { data } = await requestBillingJson({
    path: "/api/billing/credits/guardian-consents/current",
    method: "GET",
    auth: true,
    fallbackMessage: "보호자 동의 상태를 불러오지 못했어요.",
    isValid: isGuardianCurrent,
  });
  return data;
}

/** `POST /api/billing/credits/checkout/start` — shown* 값은 서버가 비교에만 쓴다(청구·지급은 서버 충전권 값). */
export async function startCreditCheckout(body: CreditCheckoutStartRequest): Promise<CreditCheckoutStartResponse> {
  const { data } = await requestBillingJson({
    path: "/api/billing/credits/checkout/start",
    method: "POST",
    body,
    auth: true,
    fallbackMessage: "충전을 시작하지 못했어요.",
    isValid: isStartResponse,
  });
  return data;
}

/**
 * `POST /api/billing/credits/checkout/confirm` — 결제 실패는 HTTP 오류가 아니라 `outcome`으로 온다. 서버는 다른 승인을 최대 10초
 * 기다리고 토스 승인(65초)·조회(30초)를 하므로 재결제와 같은 120초 타임아웃을 쓴다. 같은 주문 재전송은 서버가 멱등 처리한다.
 */
export async function confirmCreditCheckout(body: CreditCheckoutConfirmRequest): Promise<CreditCheckoutResult> {
  const { data } = await requestBillingJson({
    path: "/api/billing/credits/checkout/confirm",
    method: "POST",
    body,
    auth: true,
    fallbackMessage: "충전 결과를 확인하지 못했어요.",
    isValid: isCheckoutResult,
    timeoutMs: BILLING_CHARGE_TIMEOUT_MS,
  });
  return data;
}

/** `POST /api/billing/credits/checkout/abort` — failUrl·결제창 닫힘. 멱등(이미 닫힌 주문은 그 상태를 돌려준다). */
export async function abortCreditCheckout(body: CreditCheckoutAbortRequest): Promise<CreditCheckoutAbortResponse> {
  const { data } = await requestBillingJson({
    path: "/api/billing/credits/checkout/abort",
    method: "POST",
    body,
    auth: true,
    fallbackMessage: "충전 주문을 정리하지 못했어요.",
    isValid: isAbortResponse,
  });
  return data;
}

/** `GET /api/billing/credits/orders/:orderId` — 본인 주문만. 환불된 주문(canceled·partial_canceled)에는 `outcome`이 없다. */
export async function fetchCreditOrder(orderId: string): Promise<CreditOrderStatusResponse> {
  const { data } = await requestBillingJson({
    path: `/api/billing/credits/orders/${encodeURIComponent(orderId)}`,
    method: "GET",
    auth: true,
    fallbackMessage: "충전 결과를 확인하지 못했어요.",
    isValid: isOrderStatus,
  });
  return data;
}

/** 409 `credit_conditions_changed`의 `details`(지금 값). 다른 오류이거나 형식이 맞지 않으면 null. */
export function changedCreditConditions(error: unknown): CreditConditionsChangedDetails | null {
  if (!(error instanceof ApiError) || error.code !== "credit_conditions_changed") return null;
  const details = error.details;
  if (
    !details ||
    typeof details["packId"] !== "string" ||
    !isNumber(details["amount"]) ||
    !isNumber(details["credits"]) ||
    !isNumber(details["creditsPerProblem"]) ||
    typeof details["termsVersion"] !== "string" ||
    typeof details["pricingVersion"] !== "string"
  ) {
    return null;
  }
  return {
    packId: details["packId"],
    amount: details["amount"],
    credits: details["credits"],
    creditsPerProblem: details["creditsPerProblem"],
    termsVersion: details["termsVersion"],
    pricingVersion: details["pricingVersion"],
  };
}

const HISTORY_KINDS: readonly CreditHistoryKind[] = ["charge", "use", "use_cancel", "refund", "refund_cancel", "adjust", "expire"];

function isCreditHistoryItem(value: unknown): value is CreditHistoryItem {
  return (
    isRecord(value) &&
    typeof value["id"] === "string" &&
    typeof value["occurredAt"] === "string" &&
    includes(HISTORY_KINDS, value["kind"]) &&
    typeof value["label"] === "string" &&
    isNumber(value["delta"]) &&
    isNumber(value["balanceAfter"])
  );
}

function isCreditHistory(value: unknown): value is CreditHistoryResponse {
  return (
    isRecord(value) &&
    Array.isArray(value["items"]) &&
    value["items"].every(isCreditHistoryItem) &&
    (value["nextCursor"] === null || typeof value["nextCursor"] === "string")
  );
}

/** `GET /api/billing/credits/history` — 크레딧 사용 내역(최신순, "더 보기"는 `nextCursor`). 판매가 닫혀 있어도 조회된다. */
export async function fetchCreditHistory(cursor?: string | null): Promise<CreditHistoryResponse> {
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
  const { data } = await requestBillingJson({
    path: `/api/billing/credits/history${query}`,
    method: "GET",
    auth: true,
    fallbackMessage: "크레딧 사용 내역을 불러오지 못했어요.",
    isValid: isCreditHistory,
  });
  return data;
}
