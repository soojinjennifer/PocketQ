import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/supabase/client", () => ({
  supabase: { auth: { getSession: vi.fn() } },
}));

const { supabase } = await import("../lib/supabase/client");
const checkout = await import("./billingCheckout");
const manage = await import("./billingManage");
const { BILLING_CHARGE_TIMEOUT_MS, BILLING_CHECKOUT_CONFIRM_TIMEOUT_MS } = await import("./billingRequest");
const { DEFAULT_FETCH_TIMEOUT_MS } = await import("./httpClient");

function jsonResponse(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) } as Response;
}

let timeoutSpy: { mock: { calls: unknown[][] } };

beforeEach(() => {
  vi.mocked(supabase.auth.getSession).mockResolvedValue({
    // @ts-expect-error 테스트에서는 access_token만 필요하다.
    data: { session: { access_token: "test-access-token" } },
    error: null,
  });
  // 응답 형식 검사는 이 테스트의 관심사가 아니다 — 타임아웃 값만 본다.
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(jsonResponse(200, {}))));
  timeoutSpy = vi.spyOn(AbortSignal, "timeout");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("결제 요청 타임아웃(3-2a W2)", () => {
  it("상수는 서버 최악 소요를 덮는다(첫 결제 160초 < 180초, 재결제·카드 변경·해지 취소 95초 < 120초)", () => {
    expect(BILLING_CHECKOUT_CONFIRM_TIMEOUT_MS).toBe(180_000);
    expect(BILLING_CHARGE_TIMEOUT_MS).toBe(120_000);
    expect(BILLING_CHECKOUT_CONFIRM_TIMEOUT_MS).toBeGreaterThan(65_000 + 65_000 + 30_000);
    expect(BILLING_CHARGE_TIMEOUT_MS).toBeGreaterThan(65_000 + 30_000);
    expect(DEFAULT_FETCH_TIMEOUT_MS).toBe(30_000);
  });

  it("checkout confirm 180초, retry·card change confirm·해지 취소 120초", async () => {
    await checkout.confirmCheckout({ checkoutId: "c", authKey: "a", customerKey: "k" }).catch(() => undefined);
    await checkout.retryCheckout({}).catch(() => undefined);
    await manage.confirmCardChange({ changeId: "c", authKey: "a", customerKey: "k" }).catch(() => undefined);
    await manage.undoCancelSubscription().catch(() => undefined);
    expect(timeoutSpy.mock.calls.map((call) => call[0])).toEqual([180_000, 120_000, 120_000, 120_000]);
  });

  it("그 밖의 결제 요청은 기본 30초", async () => {
    await manage.cancelSubscription().catch(() => undefined);
    expect(timeoutSpy.mock.calls.map((call) => call[0])).toEqual([30_000]);
  });
});
