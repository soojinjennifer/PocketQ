import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/supabase/client", () => ({
  supabase: { auth: { getSession: vi.fn() } },
}));

const api = await import("./guardianConsent");

function jsonResponse(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) } as Response;
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("guardianConsent API 응답 파싱 (S2 필드)", () => {
  it("조회: decidedAt·revokedAt을 그대로 돌려준다", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        state: "revoked",
        plan: { name: "Basic", amount: 27000, interval: "month" },
        refundNotice: "r",
        minorContractNotice: "m",
        decidedAt: "2026-12-30T01:20:00.000Z",
        revokedAt: "2026-12-30T01:30:00.000Z",
      }),
    );
    const view = await api.fetchGuardianConsentView("T".repeat(43));
    expect(view.decidedAt).toBe("2026-12-30T01:20:00.000Z");
    expect(view.revokedAt).toBe("2026-12-30T01:30:00.000Z");
  });

  it("결정: 승인 응답의 decidedAt·revokeToken, 거절 응답엔 revokeToken 없음", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, { state: "approved", revokeAvailable: true, decidedAt: "2026-12-30T01:20:00.000Z", revokeToken: "R".repeat(43) }),
    );
    const approved = await api.decideGuardianConsent("T".repeat(43), { decision: "approve", guardianNameConfirm: "김보호" });
    expect(approved.decidedAt).toBe("2026-12-30T01:20:00.000Z");
    expect(approved.revokeToken).toBe("R".repeat(43));

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { state: "declined", revokeAvailable: false, decidedAt: "2026-12-30T01:21:00.000Z" }));
    const declined = await api.decideGuardianConsent("T".repeat(43), { decision: "decline", guardianNameConfirm: "김보호" });
    expect(declined.decidedAt).toBe("2026-12-30T01:21:00.000Z");
    expect(declined.revokeToken).toBeUndefined();
  });

  it("철회: revokedAt", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { state: "revoked", provider: "toss", revokedAt: "2026-12-30T01:30:00.000Z" }));
    const revoked = await api.revokeGuardianConsent("R".repeat(43));
    expect(revoked.revokedAt).toBe("2026-12-30T01:30:00.000Z");
  });
});
