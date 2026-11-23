import { act, renderHook, waitFor } from "@testing-library/react";
import type { BillingStatusResponse } from "shared-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../shared/api/ApiError";

vi.mock("../../shared/api/billingStatus", () => ({ fetchBillingStatus: vi.fn() }));

const { fetchBillingStatus } = await import("../../shared/api/billingStatus");
const { useBillingStatus } = await import("./useBillingStatus");

function status(notice: BillingStatusResponse["notice"]): BillingStatusResponse {
  return {
    entitlement: "open_promo",
    canUseAi: true,
    freeAccessEndAt: "2026-12-29T15:00:00.000Z",
    trialEndsAt: "2026-11-09T01:00:00.000Z",
    openPromoEndAt: "2026-12-29T15:00:00.000Z",
    notice,
    subscription: null,
    serverNow: "2026-12-19T03:00:00.000Z",
  };
}

let visibility: DocumentVisibilityState = "visible";

beforeEach(() => {
  vi.clearAllMocks();
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useBillingStatus", () => {
  it("마운트 시 1회 조회해 notice를 돌려준다", async () => {
    vi.mocked(fetchBillingStatus).mockResolvedValue(status({ kind: "open_promo", message: "오픈 기념 무료 이용 중 · 12월 29일까지" }));
    const { result } = renderHook(() => useBillingStatus());
    expect(result.current.notice).toBeNull();
    await waitFor(() => expect(result.current.notice?.message).toBe("오픈 기념 무료 이용 중 · 12월 29일까지"));
    expect(fetchBillingStatus).toHaveBeenCalledTimes(1);
  });

  it("탭이 다시 보이면 재조회한다(숨겨질 때는 하지 않는다)", async () => {
    vi.mocked(fetchBillingStatus)
      .mockResolvedValueOnce(status({ kind: "trial", message: "무료 체험이 내일 15:00에 끝나요" }))
      .mockResolvedValueOnce(status({ kind: "trial", message: "무료 체험이 오늘 15:00에 끝나요" }));
    const { result } = renderHook(() => useBillingStatus());
    await waitFor(() => expect(result.current.notice?.message).toBe("무료 체험이 내일 15:00에 끝나요"));

    visibility = "hidden";
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(fetchBillingStatus).toHaveBeenCalledTimes(1);

    visibility = "visible";
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(result.current.notice?.message).toBe("무료 체험이 오늘 15:00에 끝나요"));
    expect(fetchBillingStatus).toHaveBeenCalledTimes(2);
  });

  it("실패(404 등)하면 notice null", async () => {
    vi.mocked(fetchBillingStatus).mockRejectedValue(new ApiError("internal_error", "x", 404));
    const { result } = renderHook(() => useBillingStatus());
    await waitFor(() => expect(fetchBillingStatus).toHaveBeenCalledTimes(1));
    expect(result.current.notice).toBeNull();
  });

  it("언마운트하면 visibilitychange 구독을 해제한다", async () => {
    vi.mocked(fetchBillingStatus).mockResolvedValue(status(null));
    const { unmount } = renderHook(() => useBillingStatus());
    await waitFor(() => expect(fetchBillingStatus).toHaveBeenCalledTimes(1));
    unmount();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(fetchBillingStatus).toHaveBeenCalledTimes(1);
  });
});
