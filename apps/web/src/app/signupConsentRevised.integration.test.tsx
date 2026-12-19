/**
 * 개정본 가입 동의(정책 2026-12 P1b 2+3번, 2026-12-30 00:00 KST~) 라우터 통합 테스트. 실제 `routeConfig` + `AuthProvider` +
 * `ProtectedRoute`를 통과시키고 Supabase·API 모듈만 mock한다. 시각은 가짜 시계(`Date`만)로 고정한다.
 * - OAuth 신규(개정본) → 게이트 4행(S02) → AI 처리 거부 저장 → 풀이 화면 인식 403 팝업
 * - 게이트 "동의하지 않고 나가기"(storage 거절) → 확인 → 계정 삭제 → /login
 * - `/register` 사전 동의 → OAuth → 복귀 → 게이트 없이 저장
 * - 시행 경계(12/29 23:59:59 / 12/30 00:00), 구버전 동의 회원은 게이트 없음(사전 동의가 남아 있어도 쓰지 않음)
 */
import type { AuthChangeEvent, Session } from "@supabase/supabase-js";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../shared/api/ApiError";
import {
  createFakeSession,
  createPreRevisionSession,
  createUnconsentedSession,
  type AuthStateListener,
} from "../test/supabaseTestUtils";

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
vi.mock("../shared/api/deleteUnconsentedAccount", () => ({ deleteUnconsentedAccount: vi.fn() }));
vi.mock("../shared/api/consents", () => ({
  fetchMyConsents: vi.fn(() => Promise.resolve({ items: [] })),
  recordConsents: vi.fn(),
  requestSignupConsentSync: vi.fn(() => Promise.resolve()),
}));
vi.mock("../shared/api/problemHistory", () => ({
  listProblemHistory: vi.fn(() => Promise.resolve({ items: [] })),
  getProblemHistoryDetail: vi.fn(),
  reopenProblemHistory: vi.fn(),
  bulkDeleteProblemHistory: vi.fn(),
}));
vi.mock("../shared/api/recognizeProblem", () => ({ recognizeProblem: vi.fn() }));
vi.mock("../shared/api/billingStatus", () => ({
  fetchBillingStatus: vi.fn().mockResolvedValue({
    entitlement: "trial",
    canUseAi: true,
    freeAccessEndAt: null,
    trialEndsAt: null,
    openPromoEndAt: null,
    notice: null,
    subscription: null,
    serverNow: "2026-12-30T00:00:00.000Z",
  }),
}));

const { AuthProvider } = await import("../features/auth/AuthProvider");
const { supabase } = await import("../shared/lib/supabase/client");
const { deleteUnconsentedAccount } = await import("../shared/api/deleteUnconsentedAccount");
const { recognizeProblem } = await import("../shared/api/recognizeProblem");
const { routeConfig } = await import("./routes");

const GATE_HEADING = "시작하기 전에 확인해 주세요";
const CUTOVER = new Date("2026-12-30T00:00:00+09:00");
const LAST_SECOND_BEFORE = new Date("2026-12-29T23:59:59+09:00");
const TERMS_REVISED = "(필수) 이용약관에 동의합니다 (v1.2)";
const COLLECTION = "(필수) 개인정보 수집·이용에 동의합니다";
const STORAGE = /^\(필수\) 계정·학습 기록 저장과 서버 운영/;
const AI = /^\(선택\) AI 풀이 요청 처리/;
const PENDING_KEY = "pocketq.pendingSignupConsent";

let authListeners: AuthStateListener[] = [];

function emitAuthChange(event: AuthChangeEvent, session: Session | null) {
  authListeners.forEach((listener) => {
    void listener(event, session);
  });
}

function startWith(session: Session | null) {
  vi.mocked(supabase.auth.getSession).mockResolvedValue({
    data: { session },
    error: null,
  } as Awaited<ReturnType<typeof supabase.auth.getSession>>);
}

function renderApp(initialEntries: string[]) {
  const router = createMemoryRouter(routeConfig, { initialEntries });
  const { container } = render(
    <AuthProvider>
      <RouterProvider router={router} />
    </AuthProvider>,
  );
  return { router, container };
}

/** `updateUser`가 저장한 메타데이터를 세션에 합쳐 USER_UPDATED를 보낸다. */
function saveMetadataInto(session: Session) {
  vi.mocked(supabase.auth.updateUser).mockImplementation((attributes) => {
    const user = {
      ...session.user,
      user_metadata: { ...session.user.user_metadata, ...attributes.data },
    };
    const updated = { ...session, user };
    startWith(updated);
    emitAuthChange("USER_UPDATED", updated);
    return Promise.resolve({ data: { user }, error: null });
  });
}

function updateUserData(): Record<string, unknown> {
  const [attributes] = vi.mocked(supabase.auth.updateUser).mock.calls[0] ?? [];
  return (attributes?.data ?? {}) as Record<string, unknown>;
}

async function writeProblem(container: HTMLElement): Promise<void> {
  const canvas = await waitFor(() => {
    const found = container.querySelector("canvas");
    if (!found) throw new Error("canvas");
    return found;
  });
  fireEvent.pointerDown(canvas, {
    pointerId: 1,
    pointerType: "pen",
    clientX: 10,
    clientY: 10,
    pressure: 0.5,
    button: 0,
    buttons: 1,
  });
  fireEvent.pointerMove(canvas, {
    pointerId: 1,
    pointerType: "pen",
    clientX: 30,
    clientY: 40,
    pressure: 0.5,
    buttons: 1,
  });
  fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: "pen", clientX: 30, clientY: 40 });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(CUTOVER);
  window.sessionStorage.clear();
  authListeners = [];
  vi.mocked(supabase.auth.onAuthStateChange).mockImplementation((callback) => {
    authListeners.push(callback);
    return { data: { subscription: { id: "s", callback: () => {}, unsubscribe: vi.fn() } } };
  });
  vi.mocked(supabase.auth.signOut).mockImplementation(() => {
    emitAuthChange("SIGNED_OUT", null);
    return Promise.resolve({ error: null });
  });
  vi.mocked(supabase.auth.signInWithOAuth).mockResolvedValue({
    data: { provider: "kakao", url: "https://kauth.kakao.com" },
    error: null,
  });
  const ctx = {
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    translate: vi.fn(),
    drawImage: vi.fn(),
    fill: vi.fn(),
    fillStyle: "",
    globalCompositeOperation: "source-over",
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () => ctx as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function toBlob(
    this: HTMLCanvasElement,
    callback: BlobCallback,
  ) {
    callback(new Blob(["x"], { type: "image/jpeg" }));
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

describe("개정본 가입 동의 — 라우터 통합", () => {
  it("OAuth 신규(개정본) → 게이트 S02 → AI 처리 거부로 시작 → 풀이 화면 인식 403 → 동의 팝업", async () => {
    const session = createUnconsentedSession({
      id: "new-kakao-user",
      user_metadata: { grade: "M2", nickname: "새싹" },
    });
    startWith(session);
    saveMetadataInto(session);
    vi.mocked(recognizeProblem).mockRejectedValue(
      new ApiError("overseas_consent_required", "동의가 필요해요", 403, {
        reason: "declined",
        bundle: "ai_processing",
      }),
    );

    const { router, container } = renderApp(["/solve/pencilcanvas"]);
    expect(await screen.findByRole("heading", { name: GATE_HEADING })).toBeInTheDocument();
    // 개정본 행: 처리방침 전체 동의 없음, 수집·이용 + 국외 이전 두 묶음.
    expect(screen.queryByRole("checkbox", { name: /개인정보처리방침에 동의합니다/ })).toBeNull();
    expect(screen.getByRole("group", { name: "개인정보 국외 이전 동의" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: AI })).not.toBeChecked();

    fireEvent.click(screen.getByRole("radio", { name: /^만 14세 이상이에요/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: TERMS_REVISED }));
    fireEvent.click(screen.getByRole("checkbox", { name: COLLECTION }));
    fireEvent.click(screen.getByRole("checkbox", { name: STORAGE }));
    fireEvent.click(screen.getByRole("button", { name: "동의하고 시작하기" }));

    expect(await screen.findByRole("button", { name: "문제 인식하기" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/solve/pencilcanvas");
    expect(updateUserData()).toMatchObject({
      consent_policy_version: "2026-12-30",
      overseas_ai_processing: "decline",
      overseas_storage_agreed_at: CUTOVER.toISOString(),
      overseas_document_version: "overseas-transfer-2026-12",
    });

    await writeProblem(container);
    fireEvent.click(screen.getByRole("button", { name: "문제 인식하기" }));
    expect(
      await screen.findByRole("alertdialog", { name: "해외 서버 이용 동의가 필요해요" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("문제를 인식하지 못했습니다")).toBeNull();
  });

  it("게이트에서 해외 서버 저장을 거절하고 '동의하지 않고 나가기' → 확인 → 계정 삭제 → 로컬 로그아웃 → /login", async () => {
    startWith(createUnconsentedSession({ id: "new-google-user", user_metadata: { grade: "M2" } }));
    vi.mocked(deleteUnconsentedAccount).mockResolvedValue("deleted");

    const { router } = renderApp(["/mypage"]);
    await screen.findByRole("heading", { name: GATE_HEADING });
    fireEvent.click(screen.getByRole("radio", { name: /^만 14세 이상이에요/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: TERMS_REVISED }));
    fireEvent.click(screen.getByRole("checkbox", { name: COLLECTION }));
    // storage(필수)를 고르지 않으면 시작할 수 없다 — 나갈 길은 삭제뿐이다.
    expect(screen.getByRole("button", { name: "동의하고 시작하기" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "동의하지 않고 나가기" }));
    const confirm = screen.getByRole("alertdialog", { name: "동의하지 않고 나갈까요?" });
    expect(within(confirm).getByRole("button", { name: "돌아가기" })).toHaveFocus();
    fireEvent.click(within(confirm).getByRole("button", { name: "삭제하고 나가기" }));

    expect(await screen.findByRole("button", { name: "이메일로 계속하기" })).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    expect(deleteUnconsentedAccount).toHaveBeenCalledTimes(1);
    expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(supabase.auth.updateUser).not.toHaveBeenCalled();
    // P2-2: 로그인 화면이 삭제 완료를 한 번 알린다.
    const notice = await screen.findByRole("dialog", { name: "계정이 삭제됐어요" });
    fireEvent.click(within(notice).getByRole("button", { name: "확인" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "계정이 삭제됐어요" })).toBeNull(),
    );
  });

  it("/register 사전 동의 → 소셜 가입 → 복귀(새 계정) → 게이트 없이 사전 동의를 저장하고 학년 설정으로", async () => {
    startWith(null);
    const first = renderApp(["/register"]);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "카카오로 가입하기" })).toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: "카카오로 가입하기" })).toBeDisabled();

    fireEvent.click(screen.getByRole("radio", { name: /^만 14세 이상이에요/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: TERMS_REVISED }));
    fireEvent.click(screen.getByRole("checkbox", { name: COLLECTION }));
    fireEvent.click(screen.getByRole("checkbox", { name: STORAGE }));
    fireEvent.click(screen.getByRole("checkbox", { name: AI }));
    fireEvent.click(screen.getByRole("button", { name: "카카오로 가입하기" }));
    await waitFor(() => expect(supabase.auth.signInWithOAuth).toHaveBeenCalledTimes(1));
    expect(window.sessionStorage.getItem(PENDING_KEY)).not.toBeNull();
    expect(first.router.state.location.pathname).toBe("/register");

    // OAuth 왕복은 페이지를 새로 연다 — 같은 탭(sessionStorage 유지), 새 계정 세션, 서비스 루트.
    cleanup();
    vi.setSystemTime(new Date(CUTOVER.getTime() + 60_000));
    const session = createUnconsentedSession({
      id: "kakao-new",
      user_metadata: { nickname: "새싹" },
    });
    startWith(session);
    saveMetadataInto(session);
    const { router } = renderApp(["/"]);

    expect(
      await screen.findByRole("heading", { name: "학년을 선택해 주세요" }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/grade-setup");
    expect(screen.queryByRole("heading", { name: GATE_HEADING })).toBeNull();
    expect(supabase.auth.updateUser).toHaveBeenCalledTimes(1);
    expect(updateUserData()).toMatchObject({
      consent_policy_version: "2026-12-30",
      terms_agreed_at: CUTOVER.toISOString(),
      privacy_agreed_at: CUTOVER.toISOString(),
      overseas_storage_agreed_at: CUTOVER.toISOString(),
      overseas_ai_processing: "agree",
    });
    expect(window.sessionStorage.getItem(PENDING_KEY)).toBeNull();
  });

  it("사전 동의가 남아 있어도 이미 동의한 기존 회원(구버전)은 게이트도 저장도 없고, 사전 동의는 버린다", async () => {
    window.sessionStorage.setItem(
      PENDING_KEY,
      JSON.stringify({
        policyVersion: "2026-12-30",
        agreedAt: CUTOVER.toISOString(),
        overseasAi: "decline",
      }),
    );
    startWith(
      createPreRevisionSession({
        id: "old-user",
        user_metadata: { grade: "M2", nickname: "새싹" },
      }),
    );

    renderApp(["/solve/pencilcanvas"]);
    expect(await screen.findByRole("button", { name: "문제 인식하기" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: GATE_HEADING })).toBeNull();
    await waitFor(() => expect(window.sessionStorage.getItem(PENDING_KEY)).toBeNull());
    expect(supabase.auth.updateUser).not.toHaveBeenCalled();
  });

  it("개정본 동의 회원(S02 메타 있음)도 게이트가 없다", async () => {
    startWith(
      createFakeSession({
        user_metadata: {
          grade: "M2",
          overseas_storage_agreed_at: CUTOVER.toISOString(),
          overseas_ai_processing: "agree",
        },
      }),
    );
    renderApp(["/solve/pencilcanvas"]);
    expect(await screen.findByRole("button", { name: "문제 인식하기" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: GATE_HEADING })).toBeNull();
  });
});

describe("시행 경계 — 라우터 통합", () => {
  it("12/29 23:59:59 KST에 연 게이트: 구버전 행(처리방침 동의, 국외 이전 없음), 나가기는 로그아웃", async () => {
    vi.setSystemTime(LAST_SECOND_BEFORE);
    startWith(createUnconsentedSession({ user_metadata: { grade: "M2" } }));

    const { router } = renderApp(["/mypage"]);
    await screen.findByRole("heading", { name: GATE_HEADING });
    expect(
      screen.getByRole("checkbox", { name: "(필수) 개인정보처리방침에 동의합니다" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "개인정보 국외 이전 동의" })).toBeNull();
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: "동의하지 않고 나가기" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    expect(deleteUnconsentedAccount).not.toHaveBeenCalled();
  });

  it("12/30 00:00:00 KST에 연 게이트: 개정본 4행", async () => {
    startWith(createUnconsentedSession({ user_metadata: { grade: "M2" } }));
    renderApp(["/mypage"]);
    await screen.findByRole("heading", { name: GATE_HEADING });
    expect(screen.getAllByRole("checkbox")).toHaveLength(4);
    expect(screen.getByRole("checkbox", { name: COLLECTION })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: STORAGE })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: AI })).toBeInTheDocument();
  });

  it("구버전 기간 /register 소셜 가입은 사전 동의 없이 바로 OAuth(복귀 뒤 게이트에서 묻는다)", async () => {
    vi.setSystemTime(LAST_SECOND_BEFORE);
    startWith(null);
    renderApp(["/register"]);
    const kakao = await screen.findByRole("button", { name: "카카오로 가입하기" });
    expect(kakao).toBeEnabled();
    await act(async () => {
      fireEvent.click(kakao);
      await Promise.resolve();
    });
    await waitFor(() => expect(supabase.auth.signInWithOAuth).toHaveBeenCalledTimes(1));
    expect(window.sessionStorage.getItem(PENDING_KEY)).toBeNull();
  });
});
