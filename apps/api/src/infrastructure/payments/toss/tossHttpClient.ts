import { parseTossBillingAuthorization, parseTossPayment } from "./sanitizeTossPayment";
import {
  TossApiError,
  TossNetworkError,
  type CancelPaymentInput,
  type ChargeBillingInput,
  type IssueBillingKeyInput,
  type TossClient,
  type TossPayment,
} from "./tossClient";

/**
 * 토스페이먼츠 HTTP 클라이언트 — Node 내장 fetch만 쓴다(새 의존성 없음).
 * - 인증: `Authorization: Basic base64("{secretKey}:")`(콜론 포함, https://docs.tosspayments.com/reference/using-api/authorization)
 * - 타임아웃 30초(AbortSignal.timeout). 타임아웃·네트워크 오류는 TossNetworkError → 호출 측이 결제 조회로 확인한다(§6.5).
 * - 빌링 결제에는 `Idempotency-Key`(= orderId).
 * 시크릿 키·빌링키·authKey는 오류 메시지·로그에 싣지 않는다(이 파일은 console을 쓰지 않는다).
 */

export const TOSS_API_BASE_URL = "https://api.tosspayments.com";
export const TOSS_TIMEOUT_MS = 30_000;

export interface TossHttpClientOptions {
  secretKey: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

function isAbortLike(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

export function createTossHttpClient({
  secretKey,
  baseUrl = TOSS_API_BASE_URL,
  timeoutMs = TOSS_TIMEOUT_MS,
  fetchImpl = fetch,
}: TossHttpClientOptions): TossClient {
  const authorization = `Basic ${Buffer.from(`${secretKey}:`, "utf8").toString("base64")}`;

  async function request(method: "GET" | "POST" | "DELETE", path: string, body?: unknown, idempotencyKey?: string): Promise<unknown> {
    const headers: Record<string, string> = { Authorization: authorization };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw isAbortLike(error)
        ? new TossNetworkError("timeout", "토스페이먼츠 응답 시간이 초과됐습니다.")
        : new TossNetworkError("network", "토스페이먼츠에 연결하지 못했습니다.");
    }
    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch (error) {
      if (isAbortLike(error)) throw new TossNetworkError("timeout", "토스페이먼츠 응답 시간이 초과됐습니다.");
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
  }

  return {
    async issueBillingKey({ authKey, customerKey }: IssueBillingKeyInput) {
      const body = await request("POST", "/v1/billing/authorizations/issue", { authKey, customerKey });
      const authorizationResult = parseTossBillingAuthorization(body);
      if (!authorizationResult) throw new TossNetworkError("invalid_response", "빌링키 발급 응답에 필요한 값이 없습니다.");
      return authorizationResult;
    },
    async chargeBilling({ billingKey, customerKey, amount, orderId, orderName, idempotencyKey }: ChargeBillingInput): Promise<TossPayment> {
      const body = await request(
        "POST",
        `/v1/billing/${encodeURIComponent(billingKey)}`,
        { customerKey, amount, orderId, orderName },
        idempotencyKey,
      );
      return parseTossPayment(body);
    },
    async getPaymentByOrderId(orderId: string): Promise<TossPayment> {
      return parseTossPayment(await request("GET", `/v1/payments/orders/${encodeURIComponent(orderId)}`));
    },
    async cancelPayment(paymentKey: string, { cancelReason, cancelAmount, idempotencyKey }: CancelPaymentInput): Promise<TossPayment> {
      const body = await request(
        "POST",
        `/v1/payments/${encodeURIComponent(paymentKey)}/cancel`,
        { cancelReason, ...(cancelAmount !== undefined ? { cancelAmount } : {}) },
        idempotencyKey,
      );
      return parseTossPayment(body);
    },
    async deleteBillingKey(billingKey: string): Promise<void> {
      await request("DELETE", `/v1/billing/${encodeURIComponent(billingKey)}`);
    },
  };
}
