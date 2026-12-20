import { parseTossBillingAuthorization, parseTossPayment, parseTossTransactions } from "./sanitizeTossPayment";
import {
  isTossBillingNotFound,
  issueIdempotencyKey,
  TossApiError,
  TossNetworkError,
  type CancelPaymentInput,
  type ChargeBillingInput,
  type IssueBillingKeyInput,
  type ListTransactionsInput,
  type TossClient,
  type TossPayment,
} from "./tossClient";
import { TOSS_LONG_TIMEOUT_MS, TOSS_LOOKUP_TIMEOUT_MS } from "./tossTimeouts";

/**
 * 토스페이먼츠 HTTP 클라이언트 — Node 내장 fetch만 쓴다(새 의존성 없음).
 * - 인증: `Authorization: Basic base64("{secretKey}:")`(콜론 포함, https://docs.tosspayments.com/reference/using-api/authorization)
 * - 타임아웃은 작업별(결제 3-2a T1): 자동결제 승인·취소·빌링키 발급·삭제·거래 조회(`listTransactions`, 3-2)는 65초(토스 문서: 승인·거래 조회 최대 60초),
 *   GET 결제 조회는 30초. 타임아웃·네트워크 오류는 TossNetworkError → 호출 측이 결제 조회로 확인한다(§6.5).
 * - 본문은 text()로 읽는다. 2xx 빈 본문은 빌링키 삭제(`allowEmpty`)에서만 성공이다(T5-a). JSON이 필요한 엔드포인트의
 *   빈 본문은 invalid_response — 결과를 모르므로 호출 측이 unknown → 조회로 확정한다.
 * - Idempotency-Key: 빌링 결제 = orderId, 취소 = 환불 키, 빌링키 발급 = "iss_" + sha256hex(authKey)(T2-d).
 * 시크릿 키·빌링키·authKey는 오류 메시지·로그에 싣지 않는다.
 */

export const TOSS_API_BASE_URL = "https://api.tosspayments.com";
export { TOSS_LONG_TIMEOUT_MS, TOSS_LOOKUP_TIMEOUT_MS } from "./tossTimeouts";

export interface TossHttpClientOptions {
  secretKey: string;
  baseUrl?: string;
  /** 작업별 타임아웃 재정의(테스트용). */
  timeouts?: { long?: number; lookup?: number };
  fetchImpl?: typeof fetch;
}

function isAbortLike(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

export type TossRequest = (
  method: "GET" | "POST" | "DELETE",
  path: string,
  timeoutMs: number,
  body?: unknown,
  idempotencyKey?: string,
  allowEmpty?: boolean,
) => Promise<unknown>;

/**
 * 토스 HTTP 요청 하나(인증·타임아웃·오류 해석). 빌링 클라이언트(아래)와 일반결제 클라이언트(`tossPaymentClient.ts`, 선불 충전 C2)가 같이 쓴다.
 * 시크릿 키는 이 함수 밖으로 나가지 않는다.
 */
export function createTossRequest({ secretKey, baseUrl = TOSS_API_BASE_URL, fetchImpl = fetch }: Pick<TossHttpClientOptions, "secretKey" | "baseUrl" | "fetchImpl">): TossRequest {
  const authorization = `Basic ${Buffer.from(`${secretKey}:`, "utf8").toString("base64")}`;

  return async function request(method, path, timeoutMs, body, idempotencyKey, allowEmpty = false) {
    const headers: Record<string, string> = { Authorization: authorization };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    let response: Response;
    let text: string;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
      text = await response.text();
    } catch (error) {
      throw isAbortLike(error)
        ? new TossNetworkError("timeout", "토스페이먼츠 응답 시간이 초과됐습니다.")
        : new TossNetworkError("network", "토스페이먼츠에 연결하지 못했습니다.");
    }
    if (allowEmpty && response.ok && text.trim() === "") return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      if (!response.ok) throw new TossApiError(response.status, "UNKNOWN_ERROR", "토스페이먼츠 오류 응답을 해석하지 못했습니다.");
      throw new TossNetworkError("invalid_response", "토스페이먼츠 응답을 해석하지 못했습니다.");
    }
    if (!response.ok) {
      const errorBody = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
      const code = typeof errorBody["code"] === "string" ? errorBody["code"] : "UNKNOWN_ERROR";
      const message = typeof errorBody["message"] === "string" ? errorBody["message"] : "토스페이먼츠 오류";
      throw new TossApiError(response.status, code, message);
    }
    return parsed;
  };
}

export function createTossHttpClient({
  secretKey,
  baseUrl = TOSS_API_BASE_URL,
  timeouts = {},
  fetchImpl = fetch,
}: TossHttpClientOptions): TossClient {
  const request = createTossRequest({ secretKey, baseUrl, fetchImpl });
  const longTimeoutMs = timeouts.long ?? TOSS_LONG_TIMEOUT_MS;
  const lookupTimeoutMs = timeouts.lookup ?? TOSS_LOOKUP_TIMEOUT_MS;

  return {
    async issueBillingKey({ authKey, customerKey }: IssueBillingKeyInput) {
      const body = await request("POST", "/v1/billing/authorizations/issue", longTimeoutMs, { authKey, customerKey }, issueIdempotencyKey(authKey));
      const authorizationResult = parseTossBillingAuthorization(body);
      if (!authorizationResult) throw new TossNetworkError("invalid_response", "빌링키 발급 응답에 필요한 값이 없습니다.");
      return authorizationResult;
    },
    async chargeBilling({ billingKey, customerKey, amount, orderId, orderName, idempotencyKey }: ChargeBillingInput): Promise<TossPayment> {
      const body = await request(
        "POST",
        `/v1/billing/${encodeURIComponent(billingKey)}`,
        longTimeoutMs,
        { customerKey, amount, orderId, orderName },
        idempotencyKey,
      );
      return parseTossPayment(body);
    },
    async getPaymentByOrderId(orderId: string): Promise<TossPayment> {
      return parseTossPayment(await request("GET", `/v1/payments/orders/${encodeURIComponent(orderId)}`, lookupTimeoutMs));
    },
    async cancelPayment(paymentKey: string, { cancelReason, cancelAmount, idempotencyKey }: CancelPaymentInput): Promise<TossPayment> {
      const body = await request(
        "POST",
        `/v1/payments/${encodeURIComponent(paymentKey)}/cancel`,
        longTimeoutMs,
        { cancelReason, ...(cancelAmount !== undefined ? { cancelAmount } : {}) },
        idempotencyKey,
      );
      return parseTossPayment(body);
    },
    async deleteBillingKey(billingKey: string): Promise<void> {
      try {
        await request("DELETE", `/v1/billing/${encodeURIComponent(billingKey)}`, longTimeoutMs, undefined, undefined, true);
      } catch (error) {
        if (!isTossBillingNotFound(error)) throw error;
        // 이미 없는 빌링키 — 지우려던 상태가 이미 됐다(T5-b). 빌링키는 로그에 싣지 않는다.
        console.info("[toss] 삭제할 빌링키가 토스에 이미 없습니다(404 NOT_FOUND_BILLING) — 삭제 완료로 처리합니다.");
      }
    },
    async listTransactions({ startDate, endDate, startingAfter, limit }: ListTransactionsInput) {
      const query = new URLSearchParams({ startDate, endDate, limit: String(limit) });
      if (startingAfter) query.set("startingAfter", startingAfter);
      const transactions = parseTossTransactions(await request("GET", `/v1/transactions?${query.toString()}`, longTimeoutMs));
      if (!transactions) throw new TossNetworkError("invalid_response", "거래 조회 응답 형식이 올바르지 않습니다.");
      return transactions;
    },
  };
}
