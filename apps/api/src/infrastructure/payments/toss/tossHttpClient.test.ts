import { describe, expect, it, vi } from "vitest";
import { createFakeTossClient } from "./fakeTossClient";
import { parseTossBillingAuthorization, parseTossPayment, sanitizeTossPayment } from "./sanitizeTossPayment";
import { isDefinitiveChargeFailure, isTossCredentialError, isTossPaymentNotFound, TossApiError, TossNetworkError } from "./tossClient";
import { createTossHttpClient } from "./tossHttpClient";

const SECRET = "test_sk_SECRETvalue123";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("tossHttpClient (내장 fetch, 실제 호출 없음)", () => {
  it("빌링키 발급: Basic base64(secret:) 인증, 본문 authKey·customerKey", async () => {
    const fetchImpl = vi.fn((_url: string | URL | Request, _init?: RequestInit) =>
      Promise.resolve(
        jsonResponse(200, {
          mId: "m",
          customerKey: "ck-1",
          billingKey: "BK_SECRET",
          cardCompany: "현대",
          cardNumber: "43301234****123*",
          card: { issuerCode: "61", number: "43301234****123*", cardType: "신용" },
        }),
      ),
    );
    const client = createTossHttpClient({ secretKey: SECRET, fetchImpl, baseUrl: "https://toss.invalid" });
    const result = await client.issueBillingKey({ authKey: "AUTH", customerKey: "ck-1" });
    expect(result).toMatchObject({ billingKey: "BK_SECRET", customerKey: "ck-1", cardCompany: "현대", cardNumber: "43301234****123*" });
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe("https://toss.invalid/v1/billing/authorizations/issue");
    const headers = (init?.headers ?? {}) as Record<string, string>;
    expect(headers["Authorization"]).toBe(`Basic ${Buffer.from(`${SECRET}:`).toString("base64")}`);
    expect(JSON.parse(init?.body as string)).toEqual({ authKey: "AUTH", customerKey: "ck-1" });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("빌링 결제: Idempotency-Key 헤더, 경로에 빌링키(인코딩)", async () => {
    const fetchImpl = vi.fn((_url: string | URL | Request, _init?: RequestInit) =>
      Promise.resolve(jsonResponse(200, { paymentKey: "pk", orderId: "pq_i_1", status: "DONE", approvedAt: "2027-01-10T14:00:00+09:00", totalAmount: 27000 })),
    );
    const client = createTossHttpClient({ secretKey: SECRET, fetchImpl, baseUrl: "https://toss.invalid" });
    const payment = await client.chargeBilling({ billingKey: "a/b=", customerKey: "ck", amount: 27000, orderId: "pq_i_1", orderName: "n", idempotencyKey: "pq_i_1" });
    expect(payment.status).toBe("DONE");
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe("https://toss.invalid/v1/billing/a%2Fb%3D");
    expect((init?.headers as Record<string, string>)["Idempotency-Key"]).toBe("pq_i_1");
    expect(JSON.parse(init?.body as string)).toEqual({ customerKey: "ck", amount: 27000, orderId: "pq_i_1", orderName: "n" });
  });

  it("오류 본문 {code,message} → TossApiError, 404 NOT_FOUND_PAYMENT 판별", async () => {
    const client = createTossHttpClient({
      secretKey: SECRET,
      fetchImpl: () => Promise.resolve(jsonResponse(404, { code: "NOT_FOUND_PAYMENT", message: "존재하지 않는 결제 정보 입니다." })),
    });
    const error = await client.getPaymentByOrderId("pq_i_1").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TossApiError);
    expect(isTossPaymentNotFound(error)).toBe(true);
  });

  it("타임아웃·네트워크 → TossNetworkError(메시지에 키 없음)", async () => {
    const timeout = createTossHttpClient({
      secretKey: SECRET,
      fetchImpl: () => Promise.reject(Object.assign(new Error("t"), { name: "TimeoutError" })),
    });
    const e1 = await timeout.getPaymentByOrderId("x").catch((e: unknown) => e);
    expect(e1).toBeInstanceOf(TossNetworkError);
    expect((e1 as TossNetworkError).kind).toBe("timeout");
    const network = createTossHttpClient({ secretKey: SECRET, fetchImpl: () => Promise.reject(new TypeError("fetch failed")) });
    const e2 = await network.getPaymentByOrderId("x").catch((e: unknown) => e);
    expect((e2 as TossNetworkError).kind).toBe("network");
    expect(String((e2 as Error).message)).not.toContain(SECRET);
  });

  it("오류 분류: 401 키 오류 / 403 카드 거절은 확정 실패 / 409·5xx는 모름", () => {
    expect(isTossCredentialError(new TossApiError(401, "UNAUTHORIZED_KEY", ""))).toBe(true);
    expect(isTossCredentialError(new TossApiError(403, "API_KEY_ACCESS_DENIED", ""))).toBe(true);
    expect(isDefinitiveChargeFailure(new TossApiError(403, "REJECT_CARD_COMPANY", ""))).toBe(true);
    expect(isDefinitiveChargeFailure(new TossApiError(400, "INVALID_CARD_EXPIRATION", ""))).toBe(true);
    expect(isDefinitiveChargeFailure(new TossApiError(409, "IDEMPOTENT_REQUEST_PROCESSING", ""))).toBe(false);
    expect(isDefinitiveChargeFailure(new TossApiError(500, "FAILED_INTERNAL_SYSTEM_PROCESSING", ""))).toBe(false);
  });
});

describe("sanitizeTossPayment", () => {
  it("허용 목록 필드만 남기고 billingKey·customerKey·키는 버린다, 카드 번호는 끝 4자리", () => {
    const raw = {
      paymentKey: "pk",
      orderId: "o",
      status: "DONE",
      approvedAt: "2027-01-10T14:00:00+09:00",
      totalAmount: 27000,
      method: "카드",
      billingKey: "BK_SECRET",
      customerKey: "CK_SECRET",
      secretKey: "test_sk_x",
      mId: "m",
      card: { issuerCode: "61", acquirerCode: "31", number: "43301234****123*", cardType: "신용", ownerType: "개인", approveNo: "1" },
      receipt: { url: "https://r" },
      failure: null,
    };
    const sanitized = sanitizeTossPayment(parseTossPayment(raw));
    const text = JSON.stringify(sanitized);
    expect(text).not.toMatch(/BK_SECRET|CK_SECRET|test_sk_|billingKey|customerKey|mId|approveNo/);
    expect(sanitized.card?.number).toBe("****123*");
    expect(sanitized.receiptUrl).toBe("https://r");
  });

  it("빌링키 발급 응답에 billingKey가 없으면 null", () => {
    expect(parseTossBillingAuthorization({ customerKey: "c" })).toBeNull();
  });
});

describe("fakeTossClient", () => {
  it("같은 Idempotency-Key 재요청은 재생하고 새로 청구하지 않는다", async () => {
    const fake = createFakeTossClient();
    const input = { billingKey: "bk", customerKey: "c", amount: 27000, orderId: "o1", orderName: "n", idempotencyKey: "o1" };
    const a = await fake.client.chargeBilling(input);
    const b = await fake.client.chargeBilling(input);
    expect(b).toEqual(a);
    expect(fake.actualCharges).toBe(1);
    expect(fake.calls.charge).toHaveLength(2);
  });
});

describe("결제 3단계 어댑터 확장(실제 호출 없음)", () => {
  it("결제 취소: POST /v1/payments/{paymentKey}/cancel, Idempotency-Key, cancels 파싱", async () => {
    const fetchImpl = vi.fn((_url: string | URL | Request, _init?: RequestInit) =>
      Promise.resolve(
        jsonResponse(200, {
          paymentKey: "pk/1",
          orderId: "pq_i_1",
          status: "PARTIAL_CANCELED",
          totalAmount: 27000,
          cancels: [{ transactionKey: "tx-1", cancelAmount: 10000, canceledAt: "2027-01-12T10:00:00+09:00", refundableAmount: 17000 }],
        }),
      ),
    );
    const client = createTossHttpClient({ secretKey: SECRET, fetchImpl, baseUrl: "https://toss.invalid" });
    const payment = await client.cancelPayment("pk/1", { cancelReason: "환불", cancelAmount: 10000, idempotencyKey: "refund-1" });
    expect(payment.cancels).toEqual([{ transactionKey: "tx-1", cancelAmount: 10000, canceledAt: "2027-01-12T10:00:00+09:00" }]);
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe("https://toss.invalid/v1/payments/pk%2F1/cancel");
    expect((init?.headers as Record<string, string>)["Idempotency-Key"]).toBe("refund-1");
    expect(JSON.parse(init?.body as string)).toEqual({ cancelReason: "환불", cancelAmount: 10000 });
  });

  it("빌링키 삭제: DELETE /v1/billing/{billingKey}", async () => {
    const fetchImpl = vi.fn((_url: string | URL | Request, _init?: RequestInit) => Promise.resolve(jsonResponse(200, {})));
    const client = createTossHttpClient({ secretKey: SECRET, fetchImpl, baseUrl: "https://toss.invalid" });
    await client.deleteBillingKey("BK_SECRET");
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe("https://toss.invalid/v1/billing/BK_SECRET");
    expect(init?.method).toBe("DELETE");
  });

  it("fake: 같은 authKey 두 번째 발급은 400(G5), 끄면 허용", async () => {
    const fake = createFakeTossClient();
    await fake.client.issueBillingKey({ authKey: "A", customerKey: "c" });
    await expect(fake.client.issueBillingKey({ authKey: "A", customerKey: "c" })).rejects.toMatchObject({ status: 400 });
    const lenient = createFakeTossClient({ rejectReusedAuthKey: false });
    await lenient.client.issueBillingKey({ authKey: "A", customerKey: "c" });
    await expect(lenient.client.issueBillingKey({ authKey: "A", customerKey: "c" })).resolves.toMatchObject({ customerKey: "c" });
  });

  it("fake: 취소 멱등 재생·초과 거절·orderId별 결제 동작", async () => {
    const fake = createFakeTossClient();
    fake.queueChargeFor("pq_n_a", { type: "decline" });
    await expect(fake.client.chargeBilling({ billingKey: "k", customerKey: "c", amount: 100, orderId: "pq_n_a", orderName: "n", idempotencyKey: "pq_n_a" })).rejects.toBeInstanceOf(TossApiError);
    const paid = await fake.client.chargeBilling({ billingKey: "k", customerKey: "c", amount: 100, orderId: "pq_n_b", orderName: "n", idempotencyKey: "pq_n_b" });
    const key = paid.paymentKey ?? "";
    await fake.client.cancelPayment(key, { cancelReason: "r", cancelAmount: 60, idempotencyKey: "r1" });
    await fake.client.cancelPayment(key, { cancelReason: "r", cancelAmount: 60, idempotencyKey: "r1" });
    expect(fake.actualCancels).toBe(1);
    await expect(fake.client.cancelPayment(key, { cancelReason: "r", cancelAmount: 60, idempotencyKey: "r2" })).rejects.toMatchObject({ status: 400 });
    expect((await fake.client.getPaymentByOrderId("pq_n_b")).status).toBe("PARTIAL_CANCELED");
    fake.queueCancel({ type: "timeout_after_cancel" });
    await expect(fake.client.cancelPayment(key, { cancelReason: "r", idempotencyKey: "r3" })).rejects.toBeInstanceOf(TossNetworkError);
    expect((await fake.client.getPaymentByOrderId("pq_n_b")).status).toBe("CANCELED");
  });
});
