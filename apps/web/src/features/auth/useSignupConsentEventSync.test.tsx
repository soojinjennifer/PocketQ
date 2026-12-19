import type { User } from "@supabase/supabase-js";
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../shared/api/consents", () => ({
  requestSignupConsentSync: vi.fn(),
}));

const { requestSignupConsentSync } = await import("../../shared/api/consents");
const { useSignupConsentEventSync } = await import("./useSignupConsentEventSync");

function user(id: string, agreedAt: string, version = "2026-12-30"): User {
  return {
    id,
    app_metadata: {},
    aud: "authenticated",
    created_at: agreedAt,
    user_metadata: { age14_confirmed_at: agreedAt, terms_agreed_at: agreedAt, privacy_agreed_at: agreedAt, consent_policy_version: version },
  };
}

const AFTER = () => new Date("2026-12-30T03:00:00.000Z");
const BEFORE = () => new Date("2026-12-22T03:00:00.000Z");

describe("useSignupConsentEventSync", () => {
  beforeEach(() => {
    vi.mocked(requestSignupConsentSync).mockReset();
    vi.mocked(requestSignupConsentSync).mockResolvedValue(undefined);
  });

  it("시행 뒤 개정본 동의면 한 번만 서버에 알린다(다시 그려도)", () => {
    const u = user("sync-a", "2026-12-30T01:00:00.000Z");
    const { rerender } = renderHook(() => useSignupConsentEventSync(u, true, AFTER));
    rerender();
    expect(requestSignupConsentSync).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["시행 전", user("sync-b", "2026-12-30T01:00:00.000Z"), true, BEFORE],
    ["시행 전 시각의 동의", user("sync-c", "2026-12-20T01:00:00.000Z"), true, AFTER],
    ["구버전 동의", user("sync-d", "2026-12-30T01:00:00.000Z", "2026-10-29"), true, AFTER],
    ["비활성(동의 게이트 중)", user("sync-e", "2026-12-30T01:00:00.000Z"), false, AFTER],
  ])("%s이면 부르지 않는다", (_name, u, enabled, now) => {
    renderHook(() => useSignupConsentEventSync(u, enabled, now));
    expect(requestSignupConsentSync).not.toHaveBeenCalled();
  });
});
