import { parseTossPayment, parseTossTransactions } from "./sanitizeTossPayment";
import { TossNetworkError, type CancelPaymentInput, type ListTransactionsInput, type TossPayment, type TossTransaction } from "./tossClient";
import { createTossRequest, TOSS_API_BASE_URL } from "./tossHttpClient";
import { TOSS_LONG_TIMEOUT_MS, TOSS_LOOKUP_TIMEOUT_MS } from "./tossTimeouts";

/**
 * 토스페이먼츠 **일반결제** API 어댑터(선불 크레딧 충전 C2, L1_BILLING §6B.6). 자동결제(빌링, `tossClient.ts`)와 계약·MID·키가 따로다 —
 * 이 클라이언트는 `TOSS_PAYMENT_SECRET_KEY`로만 만든다(빌링 키를 쓰지 않는다).
 *
 * 확인한 공식 문서(`.omc/plans/toss_billing_and_payment_plan.md` §1, 2026-12-20):
 * - 결제창 연동 guides/v2/payment-window/integration: requestPayment(리다이렉트) → successUrl `paymentKey`·`orderId`·`amount`
 *   → 금액 확인 → `POST /v1/payments/confirm {paymentKey, orderId, amount}`(10분 안). 사용자 취소(PAY_PROCESS_CANCELED)면 failUrl에 orderId가 없다.
 * - 멱등키 reference(authorization): 모든 POST, 최대 300자, 15일 유효, 처리 중 같은 키 → 409 IDEMPOTENT_REQUEST_PROCESSING.
 * - 결제 조회 `GET /v1/payments/{paymentKey}`·`GET /v1/payments/orders/{orderId}`, 취소 `POST /v1/payments/{paymentKey}/cancel`.
 *
 * 확인 필요: 승인 만료가 10분인지 30분인지(L1 Q42), 같은 orderId로 결제창을 다시 열 수 있는지(Q40), 빌링과 MID가 같은지(Q39).
 */

export interface ConfirmPaymentInput {
  paymentKey: string;
  orderId: string;
  amount: number;
  /** = `cf_{orderId}`. */
  idempotencyKey: string;
}

export interface TossPaymentClient {
  /** `POST /v1/payments/confirm`. 응답은 Payment 객체. */
  confirmPayment(input: ConfirmPaymentInput): Promise<TossPayment>;
  /** `GET /v1/payments/{paymentKey}` — 웹훅 재확인용. */
  getPayment(paymentKey: string): Promise<TossPayment>;
  /** `GET /v1/payments/orders/{orderId}` — 응답 유실·대사용. 결제가 없으면 404 NOT_FOUND_PAYMENT. */
  getPaymentByOrderId(orderId: string): Promise<TossPayment>;
  /** `POST /v1/payments/{paymentKey}/cancel {cancelReason, cancelAmount?}`. cancelAmount가 없으면 전액. */
  cancelPayment(paymentKey: string, input: CancelPaymentInput): Promise<TossPayment>;
  /** 거래 조회(일일 대조). 빌링과 MID가 다르면 이 키로 따로 본다. */
  listTransactions(input: ListTransactionsInput): Promise<TossTransaction[]>;
}

/** 승인 Idempotency-Key. 주문 1건에 승인은 1회 — 그 뒤에는 조회만 한다. */
export function confirmIdempotencyKey(orderId: string): string {
  return `cf_${orderId}`;
}

export interface TossPaymentHttpClientOptions {
  secretKey: string;
  baseUrl?: string;
  timeouts?: { long?: number; lookup?: number };
  fetchImpl?: typeof fetch;
}

export function createTossPaymentHttpClient({
  secretKey,
  baseUrl = TOSS_API_BASE_URL,
  timeouts = {},
  fetchImpl = fetch,
}: TossPaymentHttpClientOptions): TossPaymentClient {
  const request = createTossRequest({ secretKey, baseUrl, fetchImpl });
  const longTimeoutMs = timeouts.long ?? TOSS_LONG_TIMEOUT_MS;
  const lookupTimeoutMs = timeouts.lookup ?? TOSS_LOOKUP_TIMEOUT_MS;
  return {
    async confirmPayment({ paymentKey, orderId, amount, idempotencyKey }) {
      return parseTossPayment(await request("POST", "/v1/payments/confirm", longTimeoutMs, { paymentKey, orderId, amount }, idempotencyKey));
    },
    async getPayment(paymentKey) {
      return parseTossPayment(await request("GET", `/v1/payments/${encodeURIComponent(paymentKey)}`, lookupTimeoutMs));
    },
    async getPaymentByOrderId(orderId) {
      return parseTossPayment(await request("GET", `/v1/payments/orders/${encodeURIComponent(orderId)}`, lookupTimeoutMs));
    },
    async cancelPayment(paymentKey, { cancelReason, cancelAmount, idempotencyKey }) {
      return parseTossPayment(
        await request(
          "POST",
          `/v1/payments/${encodeURIComponent(paymentKey)}/cancel`,
          longTimeoutMs,
          { cancelReason, ...(cancelAmount !== undefined ? { cancelAmount } : {}) },
          idempotencyKey,
        ),
      );
    },
    async listTransactions({ startDate, endDate, startingAfter, limit }) {
      const query = new URLSearchParams({ startDate, endDate, limit: String(limit) });
      if (startingAfter) query.set("startingAfter", startingAfter);
      const transactions = parseTossTransactions(await request("GET", `/v1/transactions?${query.toString()}`, longTimeoutMs));
      if (!transactions) throw new TossNetworkError("invalid_response", "거래 조회 응답 형식이 올바르지 않습니다.");
      return transactions;
    },
  };
}

export type TossPaymentClientFactory = (secretKey: string) => TossPaymentClient;

/** 같은 시크릿 키면 인스턴스를 재사용한다. 충전 결제가 닫혀 있으면 서비스가 이 함수를 부르지 않는다. */
export function createLazyTossPaymentClientFactory(
  create: TossPaymentClientFactory = (secretKey) => createTossPaymentHttpClient({ secretKey }),
): TossPaymentClientFactory {
  let cached: { secretKey: string; client: TossPaymentClient } | null = null;
  return (secretKey) => {
    if (cached?.secretKey !== secretKey) cached = { secretKey, client: create(secretKey) };
    return cached.client;
  };
}
