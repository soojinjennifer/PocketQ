import { act, renderHook, waitFor } from "@testing-library/react";
import type { GuardianConsentView } from "shared-types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../shared/api/ApiError";
import { useGuardianConsent } from "./useGuardianConsent";

vi.mock("../../shared/api/guardianConsent", () => ({
  fetchGuardianConsentView: vi.fn(),
  decideGuardianConsent: vi.fn(),
  revokeGuardianConsent: vi.fn(),
}));

const api = await import("../../shared/api/guardianConsent");

const REVOKE_TOKEN = "rvk_hook-lifecycle-token";

const VIEW: GuardianConsentView = {
  state: "pending",
  service: "수풀잉",
  studentNickname: "새싹",
  studentEmailMasked: null,
  plan: { name: "Basic", amount: 27000, interval: "month" },
  paymentMethods: ["card"],
  cancelGuide: "설정에서 해지",
  refundNotice: "7일 이내 환불",
  refundPolicyUrl: null,
  termsVersion: "v1",
  minorContractNotice: "안내",
  guardianNameMasked: "김*수",
};

/** 승인까지 마친 훅 — 토큰은 훅 안에만 있고, 관찰은 `canRevokeHere`와 철회 API 호출 인자로만 한다. */
async function approvedHook() {
  const hook = renderHook(() => useGuardianConsent("consent-token"));
  await waitFor(() => expect(hook.result.current.state.kind).toBe("pending"));
  await act(() => hook.result.current.decide("approve", "김민수"));
  expect(hook.result.current.state).toMatchObject({ kind: "result", result: "approved", afterDecision: true });
  expect(hook.result.current.canRevokeHere).toBe(true);
  return hook;
}

async function revokeOnce(hook: Awaited<ReturnType<typeof approvedHook>>) {
  act(() => hook.result.current.revokeFlow.askConfirm());
  await act(() => hook.result.current.revokeFlow.revoke());
}

describe("useGuardianConsent — 6B 철회 토큰 생명주기(메모리에만, 보안 L-3)", () => {
  beforeEach(() => {
    vi.mocked(api.fetchGuardianConsentView).mockReset().mockResolvedValue(VIEW);
    vi.mocked(api.decideGuardianConsent).mockReset().mockResolvedValue({
      state: "approved",
      revokeAvailable: true,
      decidedAt: "2026-12-30T01:20:00.000Z",
      revokeToken: REVOKE_TOKEN,
    });
    vi.mocked(api.revokeGuardianConsent).mockReset();
  });

  it("(a) 철회 성공 → 토큰을 지운다(canRevokeHere false)", async () => {
    vi.mocked(api.revokeGuardianConsent).mockResolvedValue({
      state: "revoked",
      provider: "toss",
      revokedAt: "2026-12-30T01:30:00.000Z",
    });
    const hook = await approvedHook();
    await revokeOnce(hook);
    expect(api.revokeGuardianConsent).toHaveBeenCalledWith(REVOKE_TOKEN);
    expect(hook.result.current.revokeFlow.state.kind).toBe("revoked");
    expect(hook.result.current.canRevokeHere).toBe(false);
  });

  it("(b) 이미 철회(409) → 철회 결과 + 토큰을 지운다", async () => {
    vi.mocked(api.revokeGuardianConsent).mockRejectedValue(
      new ApiError("conflict", "이미 철회했어요.", 409, { state: "revoked" }),
    );
    const hook = await approvedHook();
    await revokeOnce(hook);
    expect(hook.result.current.revokeFlow.state).toEqual({ kind: "revoked", response: null });
    expect(hook.result.current.canRevokeHere).toBe(false);
  });

  it("(c) 없음(404) → invalid + 토큰을 지운다", async () => {
    vi.mocked(api.revokeGuardianConsent).mockRejectedValue(
      new ApiError("guardian_token_invalid", "링크를 찾을 수 없어요.", 404),
    );
    const hook = await approvedHook();
    await revokeOnce(hook);
    expect(hook.result.current.revokeFlow.state.kind).toBe("invalid");
    expect(hook.result.current.canRevokeHere).toBe(false);
  });

  it("(d) 연결 실패 → 토큰 유지, 다시 시도하면 같은 토큰으로 보낸다", async () => {
    vi.mocked(api.revokeGuardianConsent)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({ state: "revoked", provider: null, revokedAt: "2026-12-30T01:30:00.000Z" });
    const hook = await approvedHook();
    await revokeOnce(hook);
    expect(hook.result.current.revokeFlow.state.kind).toBe("error");
    expect(hook.result.current.canRevokeHere).toBe(true);

    await revokeOnce(hook);
    expect(vi.mocked(api.revokeGuardianConsent).mock.calls).toEqual([[REVOKE_TOKEN], [REVOKE_TOKEN]]);
    expect(hook.result.current.canRevokeHere).toBe(false);
  });

  it("거절 응답에는 토큰이 없다(canRevokeHere false)", async () => {
    vi.mocked(api.decideGuardianConsent).mockResolvedValue({
      state: "declined",
      revokeAvailable: false,
      decidedAt: "2026-12-30T01:20:00.000Z",
    });
    const hook = renderHook(() => useGuardianConsent("consent-token"));
    await waitFor(() => expect(hook.result.current.state.kind).toBe("pending"));
    await act(() => hook.result.current.decide("decline", "김민수"));
    expect(hook.result.current.canRevokeHere).toBe(false);
  });
});
