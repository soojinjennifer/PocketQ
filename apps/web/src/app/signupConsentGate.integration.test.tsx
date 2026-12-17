import type { AuthChangeEvent, Session } from "@supabase/supabase-js";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "../features/auth/AuthProvider";
import { deleteUnconsentedAccount } from "../shared/api/deleteUnconsentedAccount";
import { supabase } from "../shared/lib/supabase/client";
import {
  CONSENTED_METADATA,
  createFakeSession,
  createPreRevisionSession,
  createUnconsentedSession,
  type AuthStateListener,
} from "../test/supabaseTestUtils";
import { routeConfig } from "./routes";

/**
 * 가입 동의 게이트(PRD AUTH-11, Gate A) 라우터 통합 테스트.
 * mock 콜백이 아니라 실제 `routeConfig` + `AuthProvider` + `ProtectedRoute`를 통과시켜, 상태 변화와 이동이
 * 결합된 흐름(동의 저장 → USER_UPDATED, 삭제 → signOut → /login)을 검증한다.
 */

vi.mock("../shared/lib/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: vi.fn(),
      onAuthStateChange: vi.fn(),
      signInWithPassword: vi.fn(),
      signUp: vi.fn(),
      signInWithOAuth: vi.fn(),
      signOut: vi.fn(),
      updateUser: vi.fn(),
    },
  },
}));

vi.mock("../shared/api/deleteUnconsentedAccount", () => ({
  deleteUnconsentedAccount: vi.fn(),
}));

// MyPage가 마운트 시 부르는 풀이 이력 조회만 빈 목록으로 대체한다(실제 네트워크 없음).
vi.mock("../shared/api/problemHistory", () => ({
  listProblemHistory: vi.fn(() => Promise.resolve({ items: [] })),
  getProblemHistoryDetail: vi.fn(),
  reopenProblemHistory: vi.fn(),
  bulkDeleteProblemHistory: vi.fn(),
}));

// 결제 Phase 1: MyPage의 이용 안내 배너가 부르는 `GET /api/billing/status`. 안내 없음(null)으로 고정해 실제 요청을 막고
// 기존 DOM을 그대로 유지한다.
vi.mock("../shared/api/billingStatus", () => ({
  fetchBillingStatus: vi.fn().mockResolvedValue({
    entitlement: "open_promo",
    canUseAi: true,
    freeAccessEndAt: null,
    trialEndsAt: null,
    openPromoEndAt: "2026-12-29T15:00:00.000Z",
    notice: null,
    subscription: null,
    serverNow: "2026-11-23T00:00:00.000Z",
  }),
}));

const GATE_HEADING = "시작하기 전에 확인해 주세요";

let authListeners: AuthStateListener[] = [];

function emitAuthChange(event: AuthChangeEvent, session: Session | null) {
  authListeners.forEach((listener) => {
    void listener(event, session);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  authListeners = [];
  vi.mocked(supabase.auth.onAuthStateChange).mockImplementation((callback) => {
    authListeners.push(callback);
    return {
      data: { subscription: { id: "test-subscription", callback: () => {}, unsubscribe: vi.fn() } },
    };
  });
  vi.mocked(supabase.auth.signOut).mockImplementation(() => {
    emitAuthChange("SIGNED_OUT", null);
    return Promise.resolve({ error: null });
  });
});

function startWith(session: Session | null) {
  vi.mocked(supabase.auth.getSession).mockResolvedValue({ data: { session }, error: null } as Awaited<
    ReturnType<typeof supabase.auth.getSession>
  >);
}

function renderApp(initialEntries: string[]) {
  const router = createMemoryRouter(routeConfig, { initialEntries });
  render(
    <AuthProvider>
      <RouterProvider router={router} />
    </AuthProvider>,
  );
  return router;
}

function tickAllConsents() {
  fireEvent.click(screen.getByRole("radio", { name: /^만 14세 이상이에요/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: "(필수) 이용약관에 동의합니다 (v1.2)" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "(필수) 개인정보처리방침에 동의합니다 (v1.1)" }));
}

function consentedVersionOf(session: Session): Session {
  return { ...session, user: { ...session.user, user_metadata: { ...session.user.user_metadata, ...CONSENTED_METADATA } } };
}

describe("가입 동의 게이트 — 라우터 통합", () => {
  it("1. 동의 기록이 없는 신규 사용자가 '/'로 들어오면 /grade-setup 경로에서 게이트를 본다", async () => {
    startWith(createUnconsentedSession());

    const router = renderApp(["/"]);

    expect(await screen.findByRole("heading", { name: GATE_HEADING })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/grade-setup");
    expect(screen.queryByRole("heading", { name: "학년을 선택해 주세요" })).not.toBeInTheDocument();
  });

  it.each(["/solve/pencilcanvas", "/mypage", "/camera"])(
    "2. 동의 기록이 없는 기존 사용자(학년 있음)가 %s로 직접 들어가도 같은 경로에서 게이트를 본다",
    async (path) => {
      startWith(createUnconsentedSession({ user_metadata: { grade: "M2", nickname: "새싹" } }));

      const router = renderApp([path]);

      expect(await screen.findByRole("heading", { name: GATE_HEADING })).toBeInTheDocument();
      expect(router.state.location.pathname).toBe(path);
      expect(screen.queryByRole("button", { name: "문제 인식하기" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "학년 변경" })).not.toBeInTheDocument();
    },
  );

  it("3. 동의를 저장하고 USER_UPDATED가 오면 같은 경로에서 원래 화면을 렌더한다", async () => {
    const session = createUnconsentedSession({ user_metadata: { grade: "M2" } });
    startWith(session);
    vi.mocked(supabase.auth.updateUser).mockImplementation(() => {
      const updated = consentedVersionOf(session);
      emitAuthChange("USER_UPDATED", updated);
      return Promise.resolve({ data: { user: updated.user }, error: null });
    });

    const router = renderApp(["/solve/pencilcanvas"]);
    await screen.findByRole("heading", { name: GATE_HEADING });

    tickAllConsents();
    fireEvent.click(screen.getByRole("button", { name: "동의하고 시작하기" }));

    expect(await screen.findByRole("button", { name: "문제 인식하기" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: GATE_HEADING })).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/solve/pencilcanvas");
  });

  it("3-1. USER_UPDATED가 늦게 와도 저장 응답의 user로 동의를 확인해 원래 화면으로 넘어간다(R5)", async () => {
    const session = createUnconsentedSession();
    startWith(session);
    vi.mocked(supabase.auth.updateUser).mockResolvedValue({
      data: { user: consentedVersionOf(session).user },
      error: null,
    });

    const router = renderApp(["/"]);
    await screen.findByRole("heading", { name: GATE_HEADING });

    tickAllConsents();
    fireEvent.click(screen.getByRole("button", { name: "동의하고 시작하기" }));

    expect(await screen.findByRole("heading", { name: "학년을 선택해 주세요" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/grade-setup");

    // 이벤트가 나중에 도착해도 게이트가 다시 나타나지 않는다.
    act(() => emitAuthChange("USER_UPDATED", consentedVersionOf(session)));
    expect(screen.queryByRole("heading", { name: GATE_HEADING })).not.toBeInTheDocument();
  });

  it("3-2. 저장 응답으로 기억한 동의는 그 사용자에게만 적용된다 — 같은 화면에서 다른 미동의 계정으로 바뀌면 게이트가 다시 나온다", async () => {
    const session = createUnconsentedSession({ user_metadata: { grade: "M2" } });
    startWith(session);
    // USER_UPDATED 없이 저장 응답만 동의를 알려 준다(ProtectedRoute가 사용자 id를 기억하는 경로).
    vi.mocked(supabase.auth.updateUser).mockResolvedValue({
      data: { user: consentedVersionOf(session).user },
      error: null,
    });

    renderApp(["/solve/pencilcanvas"]);
    await screen.findByRole("heading", { name: GATE_HEADING });
    tickAllConsents();
    fireEvent.click(screen.getByRole("button", { name: "동의하고 시작하기" }));
    expect(await screen.findByRole("button", { name: "문제 인식하기" })).toBeInTheDocument();

    // 같은 마운트에서 다른 미동의 계정으로 세션이 바뀐다(다른 탭 로그인 등).
    act(() =>
      emitAuthChange(
        "SIGNED_IN",
        createUnconsentedSession({ id: "another-user-id", user_metadata: { grade: "M2" } }),
      ),
    );

    expect(await screen.findByRole("heading", { name: GATE_HEADING })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "문제 인식하기" })).not.toBeInTheDocument();
  });

  it("4. '동의하지 않고 나가기'를 누르면 로그아웃 뒤 /login에 도착한다(기존 '다른 계정으로 로그인'과 같은 동작)", async () => {
    startWith(createUnconsentedSession({ user_metadata: { grade: "M2" } }));

    const router = renderApp(["/mypage"]);
    await screen.findByRole("heading", { name: GATE_HEADING });

    fireEvent.click(screen.getByRole("button", { name: "동의하지 않고 나가기" }));

    expect(await screen.findByRole("button", { name: "이메일로 계속하기" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/login");
  });

  it.each(["/solve/pencilcanvas", "/grade-setup"])(
    "5. 동의를 마친 사용자는 %s에서 게이트를 보지 않는다",
    async (path) => {
      startWith(createFakeSession({ user_metadata: { grade: "M2" } }));

      renderApp([path]);

      if (path === "/grade-setup") {
        expect(await screen.findByRole("heading", { name: "학년을 선택해 주세요" })).toBeInTheDocument();
      } else {
        expect(await screen.findByRole("button", { name: "문제 인식하기" })).toBeInTheDocument();
      }
      expect(screen.queryByRole("heading", { name: GATE_HEADING })).not.toBeInTheDocument();
    },
  );

  it("6. 동의를 마친 사용자가 마이페이지에서 '학년 변경'으로 /grade-setup에 가도 게이트가 다시 나오지 않는다", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1", nickname: "지민" } }));

    const router = renderApp(["/mypage"]);
    fireEvent.click(await screen.findByRole("button", { name: "학년 변경" }));

    expect(await screen.findByRole("heading", { name: "학년을 선택해 주세요" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/grade-setup");
    expect(screen.queryByRole("heading", { name: GATE_HEADING })).not.toBeInTheDocument();
  });

  it("7. 만 14세 미만 → 삭제하면 계정 삭제 API, 로컬 로그아웃 뒤 /login에 도착한다", async () => {
    startWith(createUnconsentedSession({ user_metadata: { grade: "M1" } }));
    vi.mocked(deleteUnconsentedAccount).mockResolvedValue("deleted");

    const router = renderApp(["/solve/pencilcanvas"]);
    await screen.findByRole("heading", { name: GATE_HEADING });

    fireEvent.click(screen.getByRole("radio", { name: /^만 14세 미만이에요/ }));
    fireEvent.click(screen.getByRole("button", { name: "삭제하고 나가기" }));

    expect(await screen.findByRole("button", { name: "이메일로 계속하기" })).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    // 최종 이동은 replace다. 여기서는 로그아웃 뒤 ProtectedRoute도 /login으로 replace하므로, 훅 자체의 replace(D5)는
    // `SignupConsentGate.test.tsx`에서 따로 고정한다.
    expect(router.state.historyAction).toBe("REPLACE");
    expect(deleteUnconsentedAccount).toHaveBeenCalledTimes(1);
    expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(supabase.auth.updateUser).not.toHaveBeenCalled();
  });
});

/**
 * AUTH-12 재동의 — 실제 라우터 통합. 시각은 가짜 시계(`Date`만)로 고정한다. 구버전(2026-10-29) 동의 사용자는 2026-12-30 00:00:00 KST
 * 정각부터 모든 보호 경로에서 재동의 게이트를 보고, 1초 전에는 보지 않는다.
 */
describe("재동의 게이트(AUTH-12) — 라우터 통합", () => {
  const RECONSENT_HEADING = "이용약관과 개인정보처리방침이 바뀌었어요";
  const CUTOVER = new Date("2026-12-30T00:00:00+09:00");
  const ONE_SECOND_BEFORE = new Date("2026-12-29T23:59:59+09:00");

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(CUTOVER);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function oldVersionSession(): Session {
    return createPreRevisionSession({ id: "old-user", user_metadata: { grade: "M2", nickname: "새싹" } });
  }

  /** 로그인 폼으로 로그인한다. `signInWithPassword`가 SIGNED_IN을 보낸다. */
  function signInWith(session: Session) {
    startWith(null);
    vi.mocked(supabase.auth.signInWithPassword).mockImplementation(() => {
      emitAuthChange("SIGNED_IN", session);
      return Promise.resolve({ data: { user: session.user, session }, error: null } as Awaited<
        ReturnType<typeof supabase.auth.signInWithPassword>
      >);
    });
  }

  async function logInWithEmail() {
    await waitFor(() => expect(screen.getByLabelText("이메일")).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "student@example.com" } });
    fireEvent.change(screen.getByLabelText("비밀번호"), { target: { value: "correct-password" } });
    fireEvent.click(screen.getByRole("button", { name: "이메일로 계속하기" }));
    fireEvent.click(await screen.findByRole("button", { name: "계속하기" }));
  }

  /** Supabase처럼 `data`를 최상위 키 단위로 합쳐 저장하고 USER_UPDATED를 보낸다. */
  function mergeOnUpdate(session: Session) {
    vi.mocked(supabase.auth.updateUser).mockImplementation((attributes) => {
      const updated: Session = {
        ...session,
        user: { ...session.user, user_metadata: { ...session.user.user_metadata, ...(attributes.data ?? {}) } },
      };
      emitAuthChange("USER_UPDATED", updated);
      return Promise.resolve({ data: { user: updated.user }, error: null } as Awaited<
        ReturnType<typeof supabase.auth.updateUser>
      >);
    });
  }

  it("R1. 12/30 00:00:00 KST 구버전 사용자: 로그인 → /solve 재동의 게이트 → 동의 → 같은 /solve, 이력 보존, 재진입 시 게이트 없음", async () => {
    const session = oldVersionSession();
    signInWith(session);
    mergeOnUpdate(session);

    const router = renderApp(["/login"]);
    await logInWithEmail();

    expect(await screen.findByRole("heading", { name: RECONSENT_HEADING })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/solve/pencilcanvas");
    expect(screen.queryByRole("button", { name: "문제 인식하기" })).not.toBeInTheDocument();

    tickAllConsents();
    fireEvent.click(screen.getByRole("button", { name: "동의하고 계속하기" }));

    expect(await screen.findByRole("button", { name: "문제 인식하기" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/solve/pencilcanvas");
    expect(screen.queryByRole("heading", { name: RECONSENT_HEADING })).not.toBeInTheDocument();

    const [attributes] = vi.mocked(supabase.auth.updateUser).mock.calls[0] ?? [];
    const data = (attributes?.data ?? {}) as Record<string, unknown>;
    expect(data["consent_policy_version"]).toBe("2026-12-30");
    expect(data["consent_history"]).toEqual([
      { version: "2026-10-29", agreed_at: "2026-11-01T00:00:00.000Z", age_band: "14_plus", source: "migrated" },
      { version: "2026-12-30", agreed_at: CUTOVER.toISOString(), age_band: "14_plus", source: "reconsent" },
    ]);

    // 다른 보호 화면으로 갔다가 돌아와도 게이트는 다시 나오지 않는다.
    await act(async () => {
      await router.navigate("/mypage");
    });
    expect(await screen.findByRole("button", { name: "학년 변경" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: RECONSENT_HEADING })).not.toBeInTheDocument();
    await act(async () => {
      await router.navigate("/solve/pencilcanvas");
    });
    expect(await screen.findByRole("button", { name: "문제 인식하기" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: RECONSENT_HEADING })).not.toBeInTheDocument();
    expect(supabase.auth.updateUser).toHaveBeenCalledTimes(1);
  });

  it.each(["/solve/pencilcanvas", "/mypage", "/grade-setup", "/camera"])(
    "R2. 시행 시각부터 구버전 사용자는 %s에서도 같은 경로에서 재동의 게이트를 본다",
    async (path) => {
      startWith(oldVersionSession());

      const router = renderApp([path]);

      expect(await screen.findByRole("heading", { name: RECONSENT_HEADING })).toBeInTheDocument();
      expect(router.state.location.pathname).toBe(path);
    },
  );

  it("R3. 12/29 23:59:59 KST에는 구버전 사용자도 게이트 없이 원래 화면을 본다", async () => {
    vi.setSystemTime(ONE_SECOND_BEFORE);
    startWith(oldVersionSession());

    renderApp(["/solve/pencilcanvas"]);

    expect(await screen.findByRole("button", { name: "문제 인식하기" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: RECONSENT_HEADING })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: GATE_HEADING })).not.toBeInTheDocument();
  });

  it.each(["/solve/pencilcanvas", "/mypage"])(
    "R4. 이 배포 뒤 동의한 사용자(버전 2026-12-30)는 시행 시각에 %s에서 게이트를 보지 않는다",
    async (path) => {
      startWith(createFakeSession({ user_metadata: { grade: "M2", nickname: "새싹" } }));

      renderApp([path]);

      if (path === "/mypage") {
        expect(await screen.findByRole("button", { name: "학년 변경" })).toBeInTheDocument();
      } else {
        expect(await screen.findByRole("button", { name: "문제 인식하기" })).toBeInTheDocument();
      }
      expect(screen.queryByRole("heading", { name: RECONSENT_HEADING })).not.toBeInTheDocument();
    },
  );

  it("R5. 동의 기록이 없는 사용자는 시행 뒤에도 재동의가 아니라 최초 동의 게이트를 본다", async () => {
    startWith(createUnconsentedSession({ user_metadata: { grade: "M2" } }));

    renderApp(["/solve/pencilcanvas"]);

    expect(await screen.findByRole("heading", { name: GATE_HEADING })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: RECONSENT_HEADING })).not.toBeInTheDocument();
  });

  it("R6. '동의하지 않아요' → 계정 삭제 → 삭제 API, 로컬 로그아웃 뒤 /login", async () => {
    startWith(oldVersionSession());
    vi.mocked(deleteUnconsentedAccount).mockResolvedValue("deleted");

    const router = renderApp(["/solve/pencilcanvas"]);
    await screen.findByRole("heading", { name: RECONSENT_HEADING });

    fireEvent.click(screen.getByRole("button", { name: "동의하지 않아요" }));
    fireEvent.click(screen.getByRole("button", { name: "계정 삭제" }));

    expect(await screen.findByRole("button", { name: "이메일로 계속하기" })).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    expect(deleteUnconsentedAccount).toHaveBeenCalledTimes(1);
    expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(supabase.auth.updateUser).not.toHaveBeenCalled();
  });

  it("R7. '동의하지 않아요' → 로그아웃 → /login, 다시 로그인하면 재동의 게이트가 다시 나온다", async () => {
    const session = oldVersionSession();
    signInWith(session);

    const router = renderApp(["/login"]);
    await logInWithEmail();
    await screen.findByRole("heading", { name: RECONSENT_HEADING });

    fireEvent.click(screen.getByRole("button", { name: "동의하지 않아요" }));
    fireEvent.click(screen.getByRole("button", { name: "로그아웃" }));

    expect(await screen.findByRole("button", { name: "이메일로 계속하기" })).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    expect(deleteUnconsentedAccount).not.toHaveBeenCalled();
    expect(supabase.auth.updateUser).not.toHaveBeenCalled();

    await logInWithEmail();
    expect(await screen.findByRole("heading", { name: RECONSENT_HEADING })).toBeInTheDocument();
  });
});
