import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./ApiError";
import { NetworkError } from "./NetworkError";

vi.mock("../lib/supabase/client", () => ({
  supabase: { auth: { getSession: vi.fn() } },
}));

const { supabase } = await import("../lib/supabase/client");
const { fetchBillingStatus } = await import("./billingStatus");

const BODY = {
  entitlement: "trial",
  canUseAi: true,
  freeAccessEndAt: "2026-12-31T06:00:00.000Z",
  trialEndsAt: "2026-12-31T06:00:00.000Z",
  openPromoEndAt: "2026-12-29T15:00:00.000Z",
  notice: { kind: "trial", message: "무료 체험이 내일 15:00에 끝나요" },
  subscription: null,
  serverNow: "2026-12-30T00:00:00.000Z",
};

function jsonResponse(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) } as Response;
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

describe("fetchBillingStatus", () => {
  it("Authorization 헤더를 담아 GET /api/billing/status를 호출하고 응답을 돌려준다", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, BODY));
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchBillingStatus()).resolves.toEqual(BODY);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/billing\/status$/);
    expect(init.method).toBe("GET");
    expect(init.headers).toEqual({ Authorization: "Bearer test-access-token" });
  });

  it("오류 응답은 ApiError(서버 code·message)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse(401, { error: { code: "unauthorized", message: "인증 토큰이 없습니다." } })),
    );
    await expect(fetchBillingStatus()).rejects.toMatchObject({ code: "unauthorized", status: 401 });
  });

  it("배포 전 404(본문 없음)도 ApiError", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 404, json: () => Promise.reject(new Error("html")) }));
    await expect(fetchBillingStatus()).rejects.toBeInstanceOf(ApiError);
  });

  it("V-5 expired 사유 필드(expiredReason)가 있어도 그대로 받는다(notice.kind는 expired)", async () => {
    const expired = {
      ...BODY,
      entitlement: "expired",
      canUseAi: false,
      notice: { kind: "expired", message: "Basic 구독 기간이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요." },
      expiredReason: "canceled",
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(200, expired)));
    await expect(fetchBillingStatus()).resolves.toEqual(expired);
  });

  it("형식이 다르면 ApiError", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(200, { ...BODY, notice: { kind: "other", message: "x" } })));
    await expect(fetchBillingStatus()).rejects.toBeInstanceOf(ApiError);
  });

  it("연결 실패는 NetworkError", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await expect(fetchBillingStatus()).rejects.toBeInstanceOf(NetworkError);
  });
});
