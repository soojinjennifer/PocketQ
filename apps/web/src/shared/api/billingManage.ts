import type {
  BillingSubscriptionResponse,
  CancelSubscriptionResponse,
  CardChangeConfirmRequest,
  CardChangeResult,
  CardChangeStartResponse,
  PaymentHistoryResponse,
  UndoCancelResponse,
} from "shared-types";
import { BILLING_CHARGE_TIMEOUT_MS, isRecord, requestBillingJson } from "./billingRequest";

/**
 * 결제 Phase 3-1 구독 관리 API(`apps/api/src/modules/billing/subscription.router.ts`). 기존 `billingCheckout`과 같은
 * `requestBillingJson` 패턴 — 서버 오류는 `ApiError`, 연결 실패는 `NetworkError`로 던진다. 형식 검사는 화면이 쓰는 필드만 본다.
 */

const CARD_CHANGE_OUTCOMES: readonly CardChangeResult["outcome"][] = ["succeeded", "auth_failed", "processing"];

function isSubscription(value: unknown): value is BillingSubscriptionResponse {
  return (
    isRecord(value) &&
    "provider" in value &&
    "status" in value &&
    isRecord(value["actions"]) &&
    Array.isArray(value["recentPayments"])
  );
}

function isPaymentHistory(value: unknown): value is PaymentHistoryResponse {
  return isRecord(value) && Array.isArray(value["items"]) && "nextCursor" in value;
}

function isCancelResponse(value: unknown): value is CancelSubscriptionResponse {
  return isRecord(value) && value["status"] === "cancel_scheduled";
}

function isUndoResponse(value: unknown): value is UndoCancelResponse {
  return isRecord(value) && (value["status"] === "active" || value["status"] === "past_due");
}

function isCardChangeStart(value: unknown): value is CardChangeStartResponse {
  return (
    isRecord(value) &&
    typeof value["changeId"] === "string" &&
    typeof value["customerKey"] === "string" &&
    typeof value["clientKey"] === "string" &&
    typeof value["successUrl"] === "string" &&
    typeof value["failUrl"] === "string"
  );
}

function isCardChangeResult(value: unknown): value is CardChangeResult {
  return isRecord(value) && (CARD_CHANGE_OUTCOMES as readonly unknown[]).includes(value["outcome"]);
}

/** `GET /api/billing/subscription` — 구독 이력이 없으면 provider·status가 null. */
export async function fetchBillingSubscription(): Promise<BillingSubscriptionResponse> {
  const { data } = await requestBillingJson({
    path: "/api/billing/subscription",
    method: "GET",
    auth: true,
    fallbackMessage: "구독 정보를 불러오지 못했어요.",
    isValid: isSubscription,
  });
  return data;
}

/** `POST /api/billing/cancel` — 이미 해지 예약이면 같은 본문(멱등). */
export async function cancelSubscription(): Promise<CancelSubscriptionResponse> {
  const { data } = await requestBillingJson({
    path: "/api/billing/cancel",
    method: "POST",
    body: {},
    auth: true,
    fallbackMessage: "구독을 해지하지 못했어요.",
    isValid: isCancelResponse,
  });
  return data;
}

/** `POST /api/billing/cancel/undo` — 403 `guardian_consent_required`, 409 `period_ended` 등은 `ApiError`. */
export async function undoCancelSubscription(): Promise<UndoCancelResponse> {
  const { data } = await requestBillingJson({
    path: "/api/billing/cancel/undo",
    method: "POST",
    body: {},
    auth: true,
    fallbackMessage: "구독을 계속하지 못했어요.",
    isValid: isUndoResponse,
    timeoutMs: BILLING_CHARGE_TIMEOUT_MS,
  });
  return data;
}

/** `GET /api/billing/payments?cursor&limit` — 최신순, `nextCursor`가 null이면 마지막 페이지. */
export async function fetchPaymentHistory(cursor?: string | null): Promise<PaymentHistoryResponse> {
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
  const { data } = await requestBillingJson({
    path: `/api/billing/payments${query}`,
    method: "GET",
    auth: true,
    fallbackMessage: "결제 내역을 불러오지 못했어요.",
    isValid: isPaymentHistory,
  });
  return data;
}

/** `POST /api/billing/card/change/start` → 토스 카드 등록창(successUrl `/billing/card/success?changeId=…`). */
export async function startCardChange(): Promise<CardChangeStartResponse> {
  const { data } = await requestBillingJson({
    path: "/api/billing/card/change/start",
    method: "POST",
    body: {},
    auth: true,
    fallbackMessage: "카드 변경을 시작하지 못했어요.",
    isValid: isCardChangeStart,
  });
  return data;
}

/** `POST /api/billing/card/change/confirm` — 카드 인증 실패는 HTTP 오류가 아니라 `outcome: "auth_failed"`. */
export async function confirmCardChange(body: CardChangeConfirmRequest): Promise<CardChangeResult> {
  const { data } = await requestBillingJson({
    path: "/api/billing/card/change/confirm",
    method: "POST",
    body,
    auth: true,
    fallbackMessage: "카드 변경 결과를 확인하지 못했어요.",
    isValid: isCardChangeResult,
    timeoutMs: BILLING_CHARGE_TIMEOUT_MS,
  });
  return data;
}
