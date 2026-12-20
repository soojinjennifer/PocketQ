import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./ApiError";

vi.mock("../lib/supabase/client", () => ({
  supabase: { auth: { getSession: vi.fn() } },
}));

const { supabase } = await import("../lib/supabase/client");
const credits = await import("./billingCredits");

const ID = `cr_${"f".repeat(32)}`;

const PREVIEW = {
  available: true,
  blocker: null,
  ageDeclaration: "adult_19_plus",
  balance: { balance: 30, paidBalance: 30, bonusBalance: 0, problems: 3 },
  creditsPerProblem: 10,
  wonPerCredit: 100,
  packs: [{ id: "credit_10000", name: "충전권", amount: 10000, credits: 100, bonusCredits: 0, totalCredits: 100, problems: 10 }],
  notices: ["줄"],
  creditRefundNotice: "환불",
  refundPolicyUrl: "/terms-v1.2.html#refund",
  noChargeNotice: null,
  termsVersion: "t",
  refundPolicyVersion: "r",
  pricingVersion: "p",
};

function jsonResponse(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) } as Response;
}

function stub(status: number, body: unknown) {
  const fetchMock = vi.fn().mockResolvedValue(jsonResponse(status, body));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  vi.mocked(supabase.auth.getSession).mockResolvedValue({
    // @ts-expect-error 테스트에서는 access_token만 필요하다.
    data: { session: { access_token: "test-access-token" } },
    error: null,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("billingCredits API", () => {
  it("preview: 열림·닫힘을 그대로, balance.problems가 없으면(구 서버) 형식 오류", async () => {
    const fetchMock = stub(200, PREVIEW);
    await expect(credits.fetchCreditCheckoutPreview()).resolves.toEqual(PREVIEW);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/billing\/credits\/checkout-preview$/);
    expect(init.method).toBe("GET");
    expect(init.headers).toEqual({ Authorization: "Bearer test-access-token" });

    stub(200, { available: false });
    await expect(credits.fetchCreditCheckoutPreview()).resolves.toEqual({ available: false });

    stub(200, { ...PREVIEW, balance: { balance: 30, paidBalance: 30, bonusBalance: 0 } });
    await expect(credits.fetchCreditCheckoutPreview()).rejects.toBeInstanceOf(ApiError);
    stub(200, { ...PREVIEW, packs: [{ id: "x" }] });
    await expect(credits.fetchCreditCheckoutPreview()).rejects.toBeInstanceOf(ApiError);
  });

  it("start: 본문 그대로 POST, 응답 검사", async () => {
    const response = { orderId: ID, amount: 10000, orderName: "충전권", customerKey: "c", clientKey: "k", successUrl: "s", failUrl: "f" };
    const fetchMock = stub(200, response);
    const body = {
      packId: "credit_10000",
      agreeConditions: true as const,
      agreeTermsRefund: true as const,
      shownAmount: 10000,
      shownCredits: 100,
      shownCreditsPerProblem: 10,
      shownTermsVersion: "t",
      shownPricingVersion: "p",
    };
    await expect(credits.startCreditCheckout(body)).resolves.toEqual(response);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/billing\/credits\/checkout\/start$/);
    expect(JSON.parse(init.body as string)).toEqual(body);
    stub(200, { orderId: ID });
    await expect(credits.startCreditCheckout(body)).rejects.toBeInstanceOf(ApiError);
  });

  it("confirm: outcome 세 가지 검사, 서버 오류는 ApiError(details)", async () => {
    stub(200, { outcome: "processing" });
    await expect(credits.confirmCreditCheckout({ orderId: ID, paymentKey: "pk", amount: 1 })).resolves.toEqual({ outcome: "processing" });
    stub(200, { outcome: "payment_failed", failure: { code: "X", message: "m" } });
    await expect(credits.confirmCreditCheckout({ orderId: ID, paymentKey: "pk", amount: 1 })).resolves.toMatchObject({ outcome: "payment_failed" });
    stub(200, { outcome: "succeeded" });
    await expect(credits.confirmCreditCheckout({ orderId: ID, paymentKey: "pk", amount: 1 })).rejects.toBeInstanceOf(ApiError);
    stub(409, { error: { code: "credit_order_not_payable", message: "불가", details: { status: "canceled" } } });
    await expect(credits.confirmCreditCheckout({ orderId: ID, paymentKey: "pk", amount: 1 })).rejects.toMatchObject({
      code: "credit_order_not_payable",
      status: 409,
      details: { status: "canceled" },
    });
  });

  it("abort·주문 조회 경로와 상태 검사(환불된 주문은 outcome 없음)", async () => {
    const abortMock = stub(200, { orderId: ID, status: "failed" });
    await expect(credits.abortCreditCheckout({ creditOrderId: ID })).resolves.toEqual({ orderId: ID, status: "failed" });
    expect((abortMock.mock.calls[0] as [string])[0]).toMatch(/\/api\/billing\/credits\/checkout\/abort$/);

    const order = { orderId: ID, status: "canceled", amount: 1, credits: 1, bonusCredits: 0, balance: { balance: 0, paidBalance: 0, bonusBalance: 0 } };
    const orderMock = stub(200, order);
    await expect(credits.fetchCreditOrder(ID)).resolves.toEqual(order);
    expect((orderMock.mock.calls[0] as [string])[0]).toMatch(new RegExp(`/api/billing/credits/orders/${ID}$`));
    stub(200, { ...order, status: "weird" });
    await expect(credits.fetchCreditOrder(ID)).rejects.toBeInstanceOf(ApiError);
  });

  it("changedCreditConditions: 409 details만 꺼낸다", () => {
    const details = { packId: "a", amount: 1, credits: 2, creditsPerProblem: 3, termsVersion: "t", pricingVersion: "p" };
    expect(credits.changedCreditConditions(new ApiError("credit_conditions_changed", "m", 409, details))).toEqual(details);
    expect(credits.changedCreditConditions(new ApiError("credit_conditions_changed", "m", 409))).toBeNull();
    expect(credits.changedCreditConditions(new ApiError("conflict", "m", 409, details))).toBeNull();
    expect(credits.changedCreditConditions(new Error("x"))).toBeNull();
  });
});
