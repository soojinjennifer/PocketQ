import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./ApiError";

vi.mock("../lib/supabase/client", () => ({
  supabase: { auth: { getSession: vi.fn() } },
}));

const { supabase } = await import("../lib/supabase/client");
const api = await import("./billingManage");

function jsonResponse(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) } as Response;
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.mocked(supabase.auth.getSession).mockResolvedValue({
    // @ts-expect-error 테스트에서는 access_token만 필요하다.
    data: { session: { access_token: "test-access-token" } },
    error: null,
  });
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function lastCall(): { url: string; init: RequestInit } {
  const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
  return { url, init };
}

describe("billingManage API", () => {
  it("GET /api/billing/subscription — Authorization 헤더", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { provider: null, status: null, actions: {}, recentPayments: [] }));
    await api.fetchBillingSubscription();
    const { url, init } = lastCall();
    expect(url).toContain("/api/billing/subscription");
    expect(init.method).toBe("GET");
    expect((init.headers as Record<string, string>)["Authorization"]).toBe("Bearer test-access-token");
  });

  it("POST cancel·undo는 빈 본문 {}", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { status: "cancel_scheduled", usableUntilDate: "2027-01-29", message: "m" }));
    await api.cancelSubscription();
    expect(lastCall().url).toContain("/api/billing/cancel");
    expect(lastCall().init.body).toBe("{}");
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { status: "active", nextBillingDate: "2027-01-30", renewalAttempted: false }));
    await api.undoCancelSubscription();
    expect(lastCall().url).toContain("/api/billing/cancel/undo");
  });

  it("undo 403 guardian_consent_required → ApiError(code·message)", async () => {
    fetchMock.mockResolvedValue(jsonResponse(403, { error: { code: "guardian_consent_required", message: "보호자 동의가 필요해요." } }));
    const error = await api.undoCancelSubscription().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe("guardian_consent_required");
    expect((error as ApiError).message).toBe("보호자 동의가 필요해요.");
  });

  it("GET payments: 첫 페이지는 쿼리 없음, 다음 페이지는 cursor 인코딩", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { items: [], nextCursor: null }));
    await api.fetchPaymentHistory(null);
    expect(lastCall().url).toMatch(/\/api\/billing\/payments$/);
    await api.fetchPaymentHistory("a b/c");
    expect(lastCall().url).toContain("/api/billing/payments?cursor=a%20b%2Fc");
  });

  it("카드 변경 start·confirm", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, { changeId: "c", customerKey: "k", clientKey: "ck", successUrl: "s", failUrl: "f" }),
    );
    await api.startCardChange();
    expect(lastCall().url).toContain("/api/billing/card/change/start");
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { outcome: "auth_failed" }));
    await expect(api.confirmCardChange({ changeId: "c", authKey: "a", customerKey: "k" })).resolves.toEqual({ outcome: "auth_failed" });
    expect(JSON.parse(lastCall().init.body as string)).toEqual({ changeId: "c", authKey: "a", customerKey: "k" });
  });

  it("형식이 맞지 않는 응답은 internal_error", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { outcome: "weird" }));
    await expect(api.confirmCardChange({ changeId: "c", authKey: "a", customerKey: "k" })).rejects.toMatchObject({ code: "internal_error" });
  });

  it("POST cancel-immediate 본문에 idempotencyKey·expectedAmount, 409 quote_changed는 changedRefundQuote로 새 견적", async () => {
    const fresh = {
      amount: 12000,
      basis: "prorated",
      remainingSeconds: 100,
      periodEnd: "2027-02-15T15:00:00.000Z",
      periodLastDay: "2027-02-15",
      quotedAt: "2027-01-27T03:00:00.000Z",
      fullRefundDeadline: "2027-01-22T15:00:00.000Z",
      refundMethod: "card_cancel",
      card: null,
    };
    fetchMock.mockResolvedValueOnce(
      jsonResponse(409, { error: { code: "quote_changed", message: "환불 예정 금액이 바뀌었어요.", details: { quote: fresh } } }),
    );
    const error: unknown = await api.cancelImmediately("ir-key-00000001", { amount: 13000, basis: "full_unused" }).catch((caught: unknown) => caught);
    expect(lastCall().url).toContain("/api/billing/cancel-immediate");
    expect(JSON.parse(lastCall().init.body as string)).toEqual({ idempotencyKey: "ir-key-00000001", expectedAmount: 13000, expectedBasis: "full_unused" });
    expect(error).toBeInstanceOf(ApiError);
    expect(api.changedRefundQuote(error)).toEqual(fresh);
    expect(api.changedRefundQuote(new ApiError("quote_changed", "m", 409, { quote: { amount: "x" } }))).toBeNull();
    expect(api.changedRefundQuote(new ApiError("refund_in_progress", "m", 409, { quote: fresh }))).toBeNull();
  });
});
