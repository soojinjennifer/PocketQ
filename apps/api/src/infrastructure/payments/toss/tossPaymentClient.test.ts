import { describe, expect, it, vi } from "vitest";
import { TossApiError, TossNetworkError } from "./tossClient";
import { confirmIdempotencyKey, createLazyTossPaymentClientFactory, createTossPaymentHttpClient } from "./tossPaymentClient";
import { TOSS_LONG_TIMEOUT_MS, TOSS_LOOKUP_TIMEOUT_MS } from "./tossTimeouts";

const SECRET = "test_sk_PAYMENTvalue123";
const BASE = "https://toss.invalid";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const PAYMENT = {
  paymentKey: "pk_1",
  orderId: "cr_" + "a".repeat(32),
  status: "DONE",
  approvedAt: "2026-12-20T10:00:00+09:00",
  totalAmount: 30000,
  method: "카드",
  card: { number: "43301234****123*", issuerCode: "61" },
  receipt: { url: "https://receipt.invalid/1" },
  cancels: null,
};

function mockFetch(status: number, body: unknown) {
  return vi.fn((_url: string | URL | Request, _init?: RequestInit) => Promise.resolve(jsonResponse(status, body)));
}

function call(fetchImpl: ReturnType<typeof mockFetch>, index = 0): { url: string; init: RequestInit; headers: Record<string, string> } {
  const [url, init] = fetchImpl.mock.calls[index] ?? [];
  const href = typeof url === "string" ? url : url instanceof URL ? url.href : (url?.url ?? "");
  return { url: href, init: init ?? {}, headers: (init?.headers ?? {}) as Record<string, string> };
}

describe("tossPaymentClient (일반결제 HTTP 어댑터, 실제 호출 없음)", () => {
  it("승인: POST /v1/payments/confirm, Basic base64(secret:), Idempotency-Key = cf_{orderId}, 본문 paymentKey·orderId·amount", async () => {
    const fetchImpl = mockFetch(200, PAYMENT);
    const client = createTossPaymentHttpClient({ secretKey: SECRET, fetchImpl, baseUrl: BASE });
    const result = await client.confirmPayment({ paymentKey: "pk_1", orderId: PAYMENT.orderId, amount: 30000, idempotencyKey: confirmIdempotencyKey(PAYMENT.orderId) });
    expect(result).toMatchObject({ paymentKey: "pk_1", orderId: PAYMENT.orderId, status: "DONE", totalAmount: 30000, receiptUrl: "https://receipt.invalid/1" });
    const { url, init, headers } = call(fetchImpl);
    expect(url).toBe(`${BASE}/v1/payments/confirm`);
    expect(init.method).toBe("POST");
    expect(headers["Authorization"]).toBe(`Basic ${Buffer.from(`${SECRET}:`).toString("base64")}`);
    expect(headers["Content-Type"]).toBe("application/json");
    expect(headers["Idempotency-Key"]).toBe(`cf_${PAYMENT.orderId}`);
    expect(JSON.parse(init.body as string)).toEqual({ paymentKey: "pk_1", orderId: PAYMENT.orderId, amount: 30000 });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("조회: GET /v1/payments/{paymentKey}·/v1/payments/orders/{orderId}(인코딩), 본문·Idempotency-Key 없음", async () => {
    const fetchImpl = mockFetch(200, PAYMENT);
    const client = createTossPaymentHttpClient({ secretKey: SECRET, fetchImpl, baseUrl: BASE });
    await client.getPayment("pk/1 ?");
    await client.getPaymentByOrderId(PAYMENT.orderId);
    const first = call(fetchImpl, 0);
    expect(first.url).toBe(`${BASE}/v1/payments/pk%2F1%20%3F`);
    expect(first.init.method).toBe("GET");
    expect(first.init.body).toBeUndefined();
    expect(first.headers["Idempotency-Key"]).toBeUndefined();
    expect(first.headers["Content-Type"]).toBeUndefined();
    expect(call(fetchImpl, 1).url).toBe(`${BASE}/v1/payments/orders/${PAYMENT.orderId}`);
  });

  it("취소: POST /v1/payments/{paymentKey}/cancel, 전액은 cancelAmount 없음, 부분은 cancelAmount, Idempotency-Key 전달", async () => {
    const fetchImpl = mockFetch(200, {
      ...PAYMENT,
      status: "PARTIAL_CANCELED",
      cancels: [{ transactionKey: "tx-1", cancelAmount: 1000, canceledAt: "2026-12-20T11:00:00+09:00", cancelStatus: "DONE" }],
    });
    const client = createTossPaymentHttpClient({ secretKey: SECRET, fetchImpl, baseUrl: BASE });
    const partial = await client.cancelPayment("pk_1", { cancelReason: "크레딧 충전 환불", cancelAmount: 1000, idempotencyKey: "crf_r1" });
    expect(partial.status).toBe("PARTIAL_CANCELED");
    expect(partial.cancels).toHaveLength(1);
    await client.cancelPayment("pk_1", { cancelReason: "크레딧 충전 환불", idempotencyKey: "crf_r2" });
    const a = call(fetchImpl, 0);
    expect(a.url).toBe(`${BASE}/v1/payments/pk_1/cancel`);
    expect(a.init.method).toBe("POST");
    expect(a.headers["Idempotency-Key"]).toBe("crf_r1");
    expect(JSON.parse(a.init.body as string)).toEqual({ cancelReason: "크레딧 충전 환불", cancelAmount: 1000 });
    const b = call(fetchImpl, 1);
    expect(b.headers["Idempotency-Key"]).toBe("crf_r2");
    expect(JSON.parse(b.init.body as string)).toEqual({ cancelReason: "크레딧 충전 환불" });
  });

  it("거래 조회: GET /v1/transactions?startDate·endDate·limit(+startingAfter), 배열이 아니면 invalid_response", async () => {
    const fetchImpl = mockFetch(200, [{ transactionKey: "tx-1", paymentKey: "pk_1", orderId: PAYMENT.orderId, status: "DONE", transactionAt: "t", amount: 30000, method: "카드", customerKey: "secret-ck" }]);
    const client = createTossPaymentHttpClient({ secretKey: SECRET, fetchImpl, baseUrl: BASE });
    const list = await client.listTransactions({ startDate: "2026-12-19T00:00:00", endDate: "2026-12-20T00:00:00", limit: 100, startingAfter: "tx-0" });
    expect(list).toEqual([{ transactionKey: "tx-1", paymentKey: "pk_1", orderId: PAYMENT.orderId, status: "DONE", transactionAt: "t", amount: 30000, method: "카드" }]);
    const url = new URL(call(fetchImpl).url);
    expect(url.pathname).toBe("/v1/transactions");
    expect(Object.fromEntries(url.searchParams)).toEqual({ startDate: "2026-12-19T00:00:00", endDate: "2026-12-20T00:00:00", limit: "100", startingAfter: "tx-0" });

    const bad = createTossPaymentHttpClient({ secretKey: SECRET, fetchImpl: mockFetch(200, { not: "array" }), baseUrl: BASE });
    await expect(bad.listTransactions({ startDate: "a", endDate: "b", limit: 1 })).rejects.toMatchObject({ kind: "invalid_response" });
  });

  it("오류 매핑: 4xx JSON → TossApiError(status, code, message), 본문 해석 불가 4xx → UNKNOWN_ERROR", async () => {
    const client = createTossPaymentHttpClient({ secretKey: SECRET, fetchImpl: mockFetch(404, { code: "NOT_FOUND_PAYMENT", message: "없음" }), baseUrl: BASE });
    const error: unknown = await client.getPaymentByOrderId("cr_x").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TossApiError);
    expect(error).toMatchObject({ status: 404, code: "NOT_FOUND_PAYMENT", message: "없음" });

    const html = vi.fn((_url: string | URL | Request, _init?: RequestInit) => Promise.resolve(new Response("<html>", { status: 502 })));
    const broken = createTossPaymentHttpClient({ secretKey: SECRET, fetchImpl: html, baseUrl: BASE });
    await expect(broken.getPayment("pk")).rejects.toMatchObject({ status: 502, code: "UNKNOWN_ERROR" });
  });

  it("네트워크 오류 → TossNetworkError(network), 타임아웃(AbortError) → TossNetworkError(timeout), 2xx 해석 불가 → invalid_response", async () => {
    const offline = vi.fn((_url: string | URL | Request, _init?: RequestInit) => Promise.reject(new TypeError("fetch failed")));
    await expect(createTossPaymentHttpClient({ secretKey: SECRET, fetchImpl: offline, baseUrl: BASE }).getPayment("pk")).rejects.toMatchObject({ kind: "network" });

    const slow = vi.fn((_url: string | URL | Request, _init?: RequestInit) => Promise.reject(new DOMException("timed out", "TimeoutError")));
    const timeout: unknown = await createTossPaymentHttpClient({ secretKey: SECRET, fetchImpl: slow, baseUrl: BASE })
      .confirmPayment({ paymentKey: "pk", orderId: "cr_x", amount: 1, idempotencyKey: "cf_cr_x" })
      .catch((e: unknown) => e);
    expect(timeout).toBeInstanceOf(TossNetworkError);
    expect(timeout).toMatchObject({ kind: "timeout" });

    const garbage = vi.fn((_url: string | URL | Request, _init?: RequestInit) => Promise.resolve(new Response("not json", { status: 200 })));
    await expect(createTossPaymentHttpClient({ secretKey: SECRET, fetchImpl: garbage, baseUrl: BASE }).getPayment("pk")).rejects.toMatchObject({ kind: "invalid_response" });
  });

  it("타임아웃 설정: 승인·취소·거래는 long, 단건 조회는 lookup", async () => {
    const spy = vi.spyOn(AbortSignal, "timeout");
    try {
      const fetchImpl = mockFetch(200, PAYMENT);
      const client = createTossPaymentHttpClient({ secretKey: SECRET, fetchImpl, baseUrl: BASE });
      await client.confirmPayment({ paymentKey: "pk", orderId: "cr_x", amount: 1, idempotencyKey: "cf_cr_x" });
      await client.getPayment("pk");
      expect(spy.mock.calls.map((c) => c[0])).toEqual([TOSS_LONG_TIMEOUT_MS, TOSS_LOOKUP_TIMEOUT_MS]);
      const custom = createTossPaymentHttpClient({ secretKey: SECRET, fetchImpl, baseUrl: BASE, timeouts: { long: 111, lookup: 22 } });
      await custom.cancelPayment("pk", { cancelReason: "r", idempotencyKey: "k" });
      await custom.getPaymentByOrderId("cr_x");
      expect(spy.mock.calls.slice(2).map((c) => c[0])).toEqual([111, 22]);
    } finally {
      spy.mockRestore();
    }
  });

  it("lazy factory: 같은 시크릿이면 인스턴스 재사용, 바뀌면 새로 만든다", () => {
    const create = vi.fn((secretKey: string) => createTossPaymentHttpClient({ secretKey, fetchImpl: mockFetch(200, PAYMENT), baseUrl: BASE }));
    const factory = createLazyTossPaymentClientFactory(create);
    const a = factory("k1");
    expect(factory("k1")).toBe(a);
    expect(factory("k2")).not.toBe(a);
    expect(create).toHaveBeenCalledTimes(2);
  });
});
