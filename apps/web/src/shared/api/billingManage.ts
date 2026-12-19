import type {
  BillingRefundQuoteResponse,
  BillingSubscriptionResponse,
  CancelImmediateResponse,
  CancelSubscriptionResponse,
  CardChangeConfirmRequest,
  CardChangeResult,
  CardChangeStartResponse,
  PaymentHistoryResponse,
  UndoCancelResponse,
} from "shared-types";
import { ApiError } from "./ApiError";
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

function isRefundQuote(value: unknown): value is BillingRefundQuoteResponse {
  return (
    isRecord(value) &&
    typeof value["amount"] === "number" &&
    (value["basis"] === "full_unused" || value["basis"] === "prorated") &&
    typeof value["periodEnd"] === "string" &&
    typeof value["periodLastDay"] === "string" &&
    typeof value["quotedAt"] === "string"
  );
}

function isCancelImmediateResponse(value: unknown): value is CancelImmediateResponse {
  return isRecord(value) && value["status"] === "refunded" && typeof value["amount"] === "number" && typeof value["message"] === "string";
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

/** `GET /api/billing/refund-quote`(정책 2026-12 P1) — 지금 즉시 해지하면 받을 환불 견적. 플래그 off면 404 `immediate_refund_unavailable`. */
export async function fetchRefundQuote(): Promise<BillingRefundQuoteResponse> {
  const { data } = await requestBillingJson({
    path: "/api/billing/refund-quote",
    method: "GET",
    auth: true,
    fallbackMessage: "환불 예정 금액을 불러오지 못했어요.",
    isValid: isRefundQuote,
  });
  return data;
}

/**
 * 409 `quote_changed`(사용자가 본 금액과 접수 시각 금액이 달라 해지하지 않음)의 새 견적(`details.quote`). 그 밖의 오류·형식 불일치면 null.
 */
export function changedRefundQuote(error: unknown): BillingRefundQuoteResponse | null {
  if (!(error instanceof ApiError) || error.code !== "quote_changed") return null;
  const quote = error.details?.["quote"];
  return isRefundQuote(quote) ? quote : null;
}

/**
 * `POST /api/billing/cancel-immediate` — 즉시 해지·환불. 서버가 토스 취소까지 기다리므로 결제 타임아웃을 쓴다.
 * 같은 `idempotencyKey`로 다시 보내면 같은 결과(환불 한 번). `expected`는 사용자가 확인한 견적(금액·근거) — 서버가 접수 시각으로 다시
 * 계산해 근거가 바뀌었거나 금액이 회차 10분어치를 넘게 줄었을 때만 해지하지 않고 409 `quote_changed`(새 견적은 `changedRefundQuote`).
 * 작은 차이는 서버가 접수 시각 금액으로 확정한다(응답 `amount`).
 */
export async function cancelImmediately(
  idempotencyKey: string,
  expected: Pick<BillingRefundQuoteResponse, "amount" | "basis">,
): Promise<CancelImmediateResponse> {
  const { data } = await requestBillingJson({
    path: "/api/billing/cancel-immediate",
    method: "POST",
    body: { idempotencyKey, expectedAmount: expected.amount, expectedBasis: expected.basis },
    auth: true,
    fallbackMessage: "즉시 해지·환불을 완료하지 못했어요.",
    isValid: isCancelImmediateResponse,
    timeoutMs: BILLING_CHARGE_TIMEOUT_MS,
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
