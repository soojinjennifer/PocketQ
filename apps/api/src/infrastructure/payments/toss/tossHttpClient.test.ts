import { describe, expect, it, vi } from "vitest";
import { createFakeTossClient } from "./fakeTossClient";
import { parseTossBillingAuthorization, parseTossPayment, sanitizeTossPayment } from "./sanitizeTossPayment";
import { createHash } from "node:crypto";
import {
  BILLING_KEY_DELETE_RETRY_DELAY_MS,
  deleteBillingKeyWithRetry,
  isDefinitiveChargeFailure,
  isTossCredentialError,
  isTossPaymentNotFound,
  issueIdempotencyKey,
  sumDoneCancels,
  TOSS_MAYBE_PROCESSED_CODES,
  TossApiError,
  TossNetworkError,
} from "./tossClient";
import { createTossHttpClient, TOSS_LONG_TIMEOUT_MS, TOSS_LOOKUP_TIMEOUT_MS } from "./tossHttpClient";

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

  it("빌링키 발급: 최상위 cardCompany가 없으면 card.issuerCode '61' → '현대'(테스트 키 실제 응답 형태)", async () => {
    const fetchImpl = vi.fn((_url: string | URL | Request, _init?: RequestInit) =>
      Promise.resolve(
        jsonResponse(200, {
          mId: "m",
          customerKey: "ck-1",
          billingKey: "BK_SECRET",
          cardNumber: "43301234****941*",
          card: { issuerCode: "61", acquirerCode: "61", number: "43301234****941*", cardType: "신용", ownerType: "개인" },
        }),
      ),
    );
    const client = createTossHttpClient({ secretKey: SECRET, fetchImpl, baseUrl: "https://toss.invalid" });
    const result = await client.issueBillingKey({ authKey: "AUTH", customerKey: "ck-1" });
    expect(result.cardCompany).toBe("현대");
    expect(result.card).toEqual({ issuerCode: "61", acquirerCode: "61", number: "43301234****941*", cardType: "신용", ownerType: "개인" });
  });

  it("발급 응답 카드사 우선순위: 최상위 cardCompany → issuerCode 코드표 → null", () => {
    const base = { billingKey: "BK", customerKey: "ck" };
    // 최상위 값이 있으면 issuerCode보다 먼저 쓴다.
    expect(parseTossBillingAuthorization({ ...base, cardCompany: "신한", card: { issuerCode: "61" } })?.cardCompany).toBe("신한");
    // 최상위가 null·빈 문자열·비문자열이면 issuerCode로 채운다.
    expect(parseTossBillingAuthorization({ ...base, cardCompany: null, card: { issuerCode: "61" } })?.cardCompany).toBe("현대");
    expect(parseTossBillingAuthorization({ ...base, cardCompany: "", card: { issuerCode: "41" } })?.cardCompany).toBe("신한");
    expect(parseTossBillingAuthorization({ ...base, cardCompany: 61, card: { issuerCode: "7A" } })?.cardCompany).toBe("AMEX");
    // 모르는 코드·card 없음·issuerCode 없음 → null(지어내지 않는다).
    expect(parseTossBillingAuthorization({ ...base, card: { issuerCode: "99" } })?.cardCompany).toBeNull();
    expect(parseTossBillingAuthorization({ ...base })?.cardCompany).toBeNull();
    expect(parseTossBillingAuthorization({ ...base, card: { acquirerCode: "61" } })?.cardCompany).toBeNull();
    expect(parseTossBillingAuthorization({ ...base, card: { issuerCode: 61 } })?.cardCompany).toBeNull();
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
    expect(payment.cancels).toEqual([{ transactionKey: "tx-1", cancelAmount: 10000, canceledAt: "2027-01-12T10:00:00+09:00", cancelStatus: null }]);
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

  it("fake 발급 기본값은 실제 응답처럼 최상위 cardCompany 없이 issuerCode '61'만 → 코드표로 '현대'", async () => {
    const fake = createFakeTossClient();
    fake.queueIssue({ type: "success", issuerCode: "41" });
    fake.queueIssue({ type: "success", issuerCode: null });
    fake.queueIssue({ type: "success", cardCompany: "롯데" });
    const byDefault = await fake.client.issueBillingKey({ authKey: "A1", customerKey: "c" });
    expect(byDefault.cardCompany).toBe("신한");
    expect(byDefault.card?.issuerCode).toBe("41");
    expect((await fake.client.issueBillingKey({ authKey: "A2", customerKey: "c" })).cardCompany).toBeNull();
    expect((await fake.client.issueBillingKey({ authKey: "A3", customerKey: "c" })).cardCompany).toBe("롯데");
    const plain = await fake.client.issueBillingKey({ authKey: "A4", customerKey: "c" });
    expect(plain.cardCompany).toBe("현대");
    expect(plain.card?.issuerCode).toBe("61");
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

describe("결제 3-2a 핫픽스 — HTTP 어댑터(실제 호출 없음)", () => {
  it("빌링키 삭제 성공(200 + 빈 본문)은 성공이다(invalid_response 아님, T5-a)", async () => {
    for (const body of [null, "", "  "]) {
      const client = createTossHttpClient({ secretKey: SECRET, fetchImpl: () => Promise.resolve(new Response(body, { status: 200 })) });
      await expect(client.deleteBillingKey("BK_SECRET")).resolves.toBeUndefined();
    }
  });

  it("빌링키 삭제 404 NOT_FOUND_BILLING은 성공(info 로그, 빌링키 없음), 그 밖의 오류는 던진다(T5-b)", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const notFound = createTossHttpClient({
      secretKey: SECRET,
      fetchImpl: () => Promise.resolve(jsonResponse(404, { code: "NOT_FOUND_BILLING", message: "존재하지 않는 빌링 결제 인증 정보 입니다." })),
    });
    await expect(notFound.deleteBillingKey("BK_SECRET")).resolves.toBeUndefined();
    expect(info).toHaveBeenCalledTimes(1);
    expect(String(info.mock.calls[0]?.[0])).not.toContain("BK_SECRET");
    const failing = createTossHttpClient({
      secretKey: SECRET,
      fetchImpl: () => Promise.resolve(jsonResponse(500, { code: "FAILED_INTERNAL_SYSTEM_PROCESSING", message: "x" })),
    });
    await expect(failing.deleteBillingKey("BK_SECRET")).rejects.toMatchObject({ status: 500 });
    info.mockRestore();
  });

  it("JSON이 필요한 엔드포인트(승인·조회·취소·발급)의 2xx 빈 본문은 invalid_response(QA MEDIUM 회귀)", async () => {
    for (const body of [null, "", " "]) {
      const client = createTossHttpClient({ secretKey: SECRET, fetchImpl: () => Promise.resolve(new Response(body, { status: 200 })) });
      await expect(
        client.chargeBilling({ billingKey: "BK", customerKey: "ck", amount: 1, orderId: "o", orderName: "n", idempotencyKey: "o" }),
      ).rejects.toMatchObject({ name: "TossNetworkError", kind: "invalid_response" });
      await expect(client.getPaymentByOrderId("o")).rejects.toMatchObject({ kind: "invalid_response" });
      await expect(client.cancelPayment("pk", { cancelReason: "r", idempotencyKey: "r1" })).rejects.toMatchObject({ kind: "invalid_response" });
      await expect(client.issueBillingKey({ authKey: "A", customerKey: "ck" })).rejects.toMatchObject({ kind: "invalid_response" });
    }
  });

  it("2xx 빈 본문이 아닌 해석 불가 본문은 invalid_response, 오류 응답의 빈 본문은 TossApiError", async () => {
    const garbled = createTossHttpClient({ secretKey: SECRET, fetchImpl: () => Promise.resolve(new Response("<html>", { status: 200 })) });
    await expect(garbled.getPaymentByOrderId("o")).rejects.toMatchObject({ kind: "invalid_response" });
    const emptyError = createTossHttpClient({ secretKey: SECRET, fetchImpl: () => Promise.resolve(new Response("", { status: 502 })) });
    await expect(emptyError.getPaymentByOrderId("o")).rejects.toMatchObject({ status: 502, code: "UNKNOWN_ERROR" });
  });

  it("작업별 타임아웃: 승인·취소·발급·삭제 65초, GET 조회 30초(T1)", async () => {
    expect(TOSS_LONG_TIMEOUT_MS).toBe(65_000);
    expect(TOSS_LOOKUP_TIMEOUT_MS).toBe(30_000);
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    const fetchImpl = (url: string | URL | Request) => {
      const path = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      if (path.endsWith("/authorizations/issue")) return Promise.resolve(jsonResponse(200, { billingKey: "BK", customerKey: "ck" }));
      if (path.includes("/v1/billing/") && !path.endsWith("/issue")) return Promise.resolve(new Response(null, { status: 200 }));
      return Promise.resolve(jsonResponse(200, { paymentKey: "pk", orderId: "o", status: "DONE" }));
    };
    const client = createTossHttpClient({ secretKey: SECRET, fetchImpl, baseUrl: "https://toss.invalid" });
    await client.issueBillingKey({ authKey: "A", customerKey: "ck" });
    await client.chargeBilling({ billingKey: "BK", customerKey: "ck", amount: 1, orderId: "o", orderName: "n", idempotencyKey: "o" }).catch(() => undefined);
    await client.cancelPayment("pk", { cancelReason: "r", idempotencyKey: "r1" });
    await client.deleteBillingKey("BK");
    await client.getPaymentByOrderId("o");
    expect(timeoutSpy.mock.calls.map((call) => call[0])).toEqual([65_000, 65_000, 65_000, 65_000, 30_000]);
    timeoutSpy.mockRestore();
  });

  it("빌링키 발급 Idempotency-Key = iss_ + sha256hex(authKey), authKey 원문은 헤더에 없다(T2-d)", async () => {
    const authKey = "AUTH_KEY_RAW_SECRET_123";
    const fetchImpl = vi.fn((_url: string | URL | Request, _init?: RequestInit) => Promise.resolve(jsonResponse(200, { billingKey: "BK", customerKey: "ck" })));
    const client = createTossHttpClient({ secretKey: SECRET, fetchImpl });
    await client.issueBillingKey({ authKey, customerKey: "ck" });
    const headers = (fetchImpl.mock.calls[0]?.[1]?.headers ?? {}) as Record<string, string>;
    const expected = `iss_${createHash("sha256").update(authKey).digest("hex")}`;
    expect(headers["Idempotency-Key"]).toBe(expected);
    expect(issueIdempotencyKey(authKey)).toBe(expected);
    expect(expected.length).toBeLessThanOrEqual(300);
    expect(JSON.stringify(headers)).not.toContain(authKey);
  });

  it("오류 분류: '처리됐을 수 있음' 코드는 확정 실패가 아니다, INCORRECT_BASIC_AUTH_FORMAT은 키 오류(T3-a·e)", () => {
    expect([...TOSS_MAYBE_PROCESSED_CODES].sort()).toEqual(
      ["ALREADY_PROCESSING_REQUEST", "DUPLICATED_ORDER_ID", "DUPLICATED_REQUEST", "FORBIDDEN_CONSECUTIVE_REQUEST", "IDEMPOTENT_REQUEST_PROCESSING"].sort(),
    );
    expect(isDefinitiveChargeFailure(new TossApiError(400, "DUPLICATED_ORDER_ID", ""))).toBe(false);
    expect(isDefinitiveChargeFailure(new TossApiError(400, "ALREADY_PROCESSING_REQUEST", ""))).toBe(false);
    expect(isDefinitiveChargeFailure(new TossApiError(400, "DUPLICATED_REQUEST", ""))).toBe(false);
    expect(isDefinitiveChargeFailure(new TossApiError(403, "FORBIDDEN_CONSECUTIVE_REQUEST", ""))).toBe(false);
    expect(isDefinitiveChargeFailure(new TossApiError(403, "REJECT_CARD_PAYMENT", ""))).toBe(true);
    expect(isTossCredentialError(new TossApiError(403, "INCORRECT_BASIC_AUTH_FORMAT", ""))).toBe(true);
    expect(isTossCredentialError(new TossApiError(403, "REJECT_CARD_PAYMENT", ""))).toBe(false);
  });

  it("cancelStatus 파싱, DONE(또는 없음)만 합산한다(T6)", () => {
    const payment = parseTossPayment({
      cancels: [
        { transactionKey: "t1", cancelAmount: 10000, cancelStatus: "DONE" },
        { transactionKey: "t2", cancelAmount: 5000 },
        { transactionKey: "t3", cancelAmount: 7000, cancelStatus: "IN_PROGRESS" },
        { transactionKey: "t4", cancelAmount: 3000, cancelStatus: "FAILED" },
      ],
    });
    expect(payment.cancels?.map((c) => c.cancelStatus)).toEqual(["DONE", null, "IN_PROGRESS", "FAILED"]);
    expect(sumDoneCancels(payment.cancels)).toBe(15000);
    expect(sumDoneCancels(null)).toBe(0);
    expect(sanitizeTossPayment(payment).cancels?.[2]?.cancelStatus).toBe("IN_PROGRESS");
  });

  it("deleteBillingKeyWithRetry: 실패하면 1초 뒤 1회 재시도, 404는 성공, 두 번 실패면 마지막 코드(T5-c)", async () => {
    const sleeps: number[] = [];
    const sleep = (ms: number) => {
      sleeps.push(ms);
      return Promise.resolve();
    };
    const fake = createFakeTossClient();
    fake.queueDelete({ type: "server_error" });
    await expect(deleteBillingKeyWithRetry(fake.client, "BK", sleep)).resolves.toEqual({ ok: true, notFound: false });
    expect(fake.calls.deleteBillingKey).toHaveLength(2);
    expect(sleeps).toEqual([BILLING_KEY_DELETE_RETRY_DELAY_MS]);
    expect(BILLING_KEY_DELETE_RETRY_DELAY_MS).toBe(1_000);

    fake.queueDelete({ type: "not_found" });
    await expect(deleteBillingKeyWithRetry(fake.client, "BK", sleep)).resolves.toEqual({ ok: true, notFound: true });
    expect(fake.calls.deleteBillingKey).toHaveLength(3);

    fake.queueDelete({ type: "server_error" }, { type: "timeout" });
    await expect(deleteBillingKeyWithRetry(fake.client, "BK", sleep)).resolves.toEqual({ ok: false, code: "timeout" });
    fake.queueDelete({ type: "timeout" }, { type: "server_error" });
    await expect(deleteBillingKeyWithRetry(fake.client, "BK", sleep)).resolves.toEqual({ ok: false, code: "FAILED_INTERNAL_SYSTEM_PROCESSING" });
    expect(fake.calls.deleteBillingKey).toHaveLength(7);
  });
});

describe("결제 3-2a 핫픽스 — fakeTossClient 확장", () => {
  const charge = (orderId: string) => ({ billingKey: "k", customerKey: "c", amount: 27000, orderId, orderName: "n", idempotencyKey: orderId });

  it("decline 기본값은 403 REJECT_CARD_PAYMENT(T3-c)", async () => {
    const fake = createFakeTossClient({ defaultCharge: { type: "decline" } });
    await expect(fake.client.chargeBilling(charge("o1"))).rejects.toMatchObject({ status: 403, code: "REJECT_CARD_PAYMENT" });
  });

  it("재사용 authKey: 400 INVALID_BILL_KEY_REQUEST, 404 NOT_FOUND_BILLING 변형(T3-d)", async () => {
    const fake = createFakeTossClient();
    await fake.client.issueBillingKey({ authKey: "A", customerKey: "c" });
    await expect(fake.client.issueBillingKey({ authKey: "A", customerKey: "c" })).rejects.toMatchObject({ status: 400, code: "INVALID_BILL_KEY_REQUEST" });
    const notFound = createFakeTossClient({ reusedAuthKeyError: "not_found" });
    await notFound.client.issueBillingKey({ authKey: "A", customerKey: "c" });
    await expect(notFound.client.issueBillingKey({ authKey: "A", customerKey: "c" })).rejects.toMatchObject({ status: 404, code: "NOT_FOUND_BILLING" });
  });

  it("발급 멱등 재생(옵션): 같은 authKey 재요청은 첫 빌링키를 돌려주고 새로 발급하지 않는다", async () => {
    const fake = createFakeTossClient({ replayIssueIdempotency: true });
    const first = await fake.client.issueBillingKey({ authKey: "A", customerKey: "c" });
    const second = await fake.client.issueBillingKey({ authKey: "A", customerKey: "c" });
    expect(second).toEqual(first);
    const other = await fake.client.issueBillingKey({ authKey: "B", customerKey: "c" });
    expect(other.billingKey).not.toBe(first.billingKey);
    expect(fake.calls.issueIdempotencyKeys[0]).toBe(issueIdempotencyKey("A"));
    expect(fake.calls.issueIdempotencyKeys.join(",")).not.toMatch(/(^|,)A(,|$)/);
  });

  it("maybe_processed·processing_409: 오류를 주지만 토스는 승인돼 있어 조회하면 DONE, charged:false면 404", async () => {
    const fake = createFakeTossClient();
    fake.queueChargeFor("o1", { type: "maybe_processed" });
    await expect(fake.client.chargeBilling(charge("o1"))).rejects.toMatchObject({ status: 400, code: "DUPLICATED_ORDER_ID" });
    expect((await fake.client.getPaymentByOrderId("o1")).status).toBe("DONE");
    fake.queueChargeFor("o2", { type: "processing_409" });
    await expect(fake.client.chargeBilling(charge("o2"))).rejects.toMatchObject({ status: 409, code: "IDEMPOTENT_REQUEST_PROCESSING" });
    expect((await fake.client.getPaymentByOrderId("o2")).status).toBe("DONE");
    fake.queueChargeFor("o3", { type: "maybe_processed", code: "FORBIDDEN_CONSECUTIVE_REQUEST", status: 403, charged: false });
    await expect(fake.client.chargeBilling(charge("o3"))).rejects.toMatchObject({ status: 403 });
    await expect(fake.client.getPaymentByOrderId("o3")).rejects.toMatchObject({ status: 404 });
    expect(fake.actualCharges).toBe(2);
  });
});
