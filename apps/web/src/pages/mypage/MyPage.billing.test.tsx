import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, type AuthContextValue } from "../../features/auth/AuthContext";
import { createFakeSession } from "../../test/supabaseTestUtils";

vi.mock("../../shared/lib/supabase/client", () => ({
  supabase: { auth: { signOut: vi.fn() } },
}));

vi.mock("../../shared/api/problemHistory", () => ({
  listProblemHistory: vi.fn().mockResolvedValue({ items: [] }),
  getProblemHistoryDetail: vi.fn(),
  bulkDeleteProblemHistory: vi.fn(),
}));

vi.mock("../../shared/api/billingStatus", () => ({ fetchBillingStatus: vi.fn() }));

const { fetchBillingStatus } = await import("../../shared/api/billingStatus");
const { MyPage } = await import("./MyPage");

function renderMyPage() {
  const authValue: AuthContextValue = {
    status: "authenticated",
    user: createFakeSession({ user_metadata: { nickname: "지민", grade: "H1" } }).user,
    holdPublicRedirect: false,
    setHoldPublicRedirect: () => undefined,
    isPasswordRecovery: false,
    setIsPasswordRecovery: () => undefined,
  };
  return render(
    <MemoryRouter initialEntries={["/mypage"]}>
      <AuthContext.Provider value={authValue}>
        <Routes>
          <Route path="/mypage" element={<MyPage />} />
        </Routes>
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

function statusWith(notice: { kind: "open_promo" | "trial" | "expired"; message: string } | null) {
  return {
    entitlement: "open_promo" as const,
    canUseAi: true,
    freeAccessEndAt: null,
    trialEndsAt: null,
    openPromoEndAt: "2026-12-29T15:00:00.000Z",
    notice,
    subscription: null,
    serverNow: "2026-12-19T03:00:00.000Z",
  };
}

beforeEach(() => {
  vi.mocked(fetchBillingStatus).mockReset();
});

describe("MyPage — 결제 Phase 1 안내 배너", () => {
  it("배너가 프로필 헤더 카드보다 앞(main 첫 자식)에 온다", async () => {
    vi.mocked(fetchBillingStatus).mockResolvedValue(
      statusWith({ kind: "open_promo", message: "오픈 기념 무료 이용 중 · 12월 29일까지" }),
    );
    renderMyPage();
    const text = await screen.findByText("오픈 기념 무료 이용 중 · 12월 29일까지");
    const banner = text.closest('[role="status"]');
    const main = screen.getByRole("main");
    expect(main.firstElementChild).toBe(banner);
    expect(banner?.nextElementSibling).toHaveTextContent("지민");
  });

  it("안내가 없으면 배너를 그리지 않는다", async () => {
    vi.mocked(fetchBillingStatus).mockResolvedValue(statusWith(null));
    renderMyPage();
    await waitFor(() => expect(fetchBillingStatus).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByText("지민")).toBeInTheDocument());
    expect(screen.queryByText(/무료/)).toBeNull();
    expect(screen.getByRole("main").firstElementChild).toHaveTextContent("지민");
  });
});
