/**
 * NOTICE-1 약관 개정 고지 통합 테스트(`docs/PRD_WHYMATH.md` §4.14 수용 기준). 실제 `routeConfig` + `createMemoryRouter` +
 * `AuthProvider`를 통과시키고 API 모듈만 mock한다. 시계는 `Date`만 가짜로 고정한다(타이머는 실제 — RTL `waitFor`용).
 */
import type { AuthChangeEvent, Session } from "@supabase/supabase-js";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../shared/api/ApiError";
import {
  createFakeSession,
  createPreRevisionSession,
  type AuthStateListener,
} from "../test/supabaseTestUtils";

// 테스트 setup이 비운 고지 목록을 실제 상수로 되돌린다.
vi.unmock("../features/notice/legalNotices");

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
vi.mock("../shared/api/recognizeProblem", () => ({ recognizeProblem: vi.fn() }));
vi.mock("../shared/api/solveProblem", () => ({ solveProblemStream: vi.fn() }));
vi.mock("../shared/api/problemHistory", () => ({
  listProblemHistory: vi.fn(() => Promise.resolve({ items: [] })),
  getProblemHistoryDetail: vi.fn(),
  reopenProblemHistory: vi.fn(),
  bulkDeleteProblemHistory: vi.fn(),
}));
vi.mock("../shared/api/billingStatus", () => ({ fetchBillingStatus: vi.fn() }));
// 402 결제 유도 팝업은 크레딧 미리보기도 함께 부른다(BILL-12A·12D) — 크레딧 스위치 꺼짐으로 즉시 응답해 기존 BILL-2 형태를 유지한다.
vi.mock("../shared/api/billingCredits", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../shared/api/billingCredits")>()),
  fetchCreditCheckoutPreview: () => Promise.resolve({ available: false }),
}));
vi.mock("../shared/api/billingCheckout", () => ({
  fetchCheckoutPreview: vi.fn(),
  postAgeDeclaration: vi.fn(),
  requestGuardianConsent: vi.fn(),
  fetchGuardianConsentCurrent: vi.fn(),
  startCheckout: vi.fn(),
  confirmCheckout: vi.fn(),
  retryCheckout: vi.fn(),
}));

const { AuthProvider } = await import("../features/auth/AuthProvider");
const { supabase } = await import("../shared/lib/supabase/client");
const { recognizeProblem } = await import("../shared/api/recognizeProblem");
const { fetchBillingStatus } = await import("../shared/api/billingStatus");
const { fetchCheckoutPreview } = await import("../shared/api/billingCheckout");
const { routeConfig } = await import("./routes");

const NOTICE_TITLE = "유료 서비스 출시와 약관 개정 안내";
const BANNER_TEXT = "유료 서비스 출시·약관 개정 안내 · 판매 시작일은 따로 안내, 기존 회원 1월 22일 적용";
const PAYWALL_TITLE = "Basic 구독이 필요해요";
const BILLING_MESSAGE = "무료 운영 중이에요. 12월 29일까지 무료로 이용할 수 있어요.";

let authListeners: AuthStateListener[] = [];
function emitAuthChange(event: AuthChangeEvent, session: Session | null) {
  authListeners.forEach((listener) => {
    void listener(event, session);
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-23T09:00:00+09:00"));
  authListeners = [];
  vi.mocked(supabase.auth.onAuthStateChange).mockImplementation((callback) => {
    authListeners.push(callback);
    return { data: { subscription: { id: "s", callback: () => {}, unsubscribe: vi.fn() } } };
  });
  vi.mocked(recognizeProblem).mockReset();
  vi.mocked(fetchCheckoutPreview).mockResolvedValue({ available: false });
  vi.mocked(fetchBillingStatus).mockResolvedValue({
    entitlement: "open_promo",
    canUseAi: true,
    freeAccessEndAt: "2026-12-29T15:00:00.000Z",
    trialEndsAt: null,
    openPromoEndAt: "2026-12-29T15:00:00.000Z",
    notice: { kind: "open_promo", message: BILLING_MESSAGE },
    subscription: null,
    serverNow: "2026-12-23T00:00:00.000Z",
    checkoutAvailable: false,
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
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

function renderApp(initialEntries: string[]) {
  const router = createMemoryRouter(routeConfig, { initialEntries });
  const view = render(
    <AuthProvider>
      <RouterProvider router={router} />
    </AuthProvider>,
  );
  return { router, container: view.container };
}

function signInAs(userId: string) {
  vi.mocked(supabase.auth.getSession).mockResolvedValue({ data: { session: null }, error: null });
  vi.mocked(supabase.auth.signInWithPassword).mockImplementation(() => {
    const session = createPreRevisionSession({ id: userId, user_metadata: { grade: "M2" } });
    emitAuthChange("SIGNED_IN", session);
    return Promise.resolve({ data: { user: session.user, session }, error: null });
  });
}

async function logInWithEmail() {
  await waitFor(() => expect(screen.getByLabelText("이메일")).toBeInTheDocument());
  fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "student@example.com" } });
  fireEvent.change(screen.getByLabelText("비밀번호"), { target: { value: "correct-password" } });
  fireEvent.click(screen.getByRole("button", { name: "이메일로 계속하기" }));
  fireEvent.click(await screen.findByRole("button", { name: "계속하기" }));
}

async function writeProblem(container: HTMLElement): Promise<void> {
  const canvas = await waitFor(() => {
    const found = container.querySelector("canvas");
    if (!found) throw new Error("canvas");
    return found;
  });
  fireEvent.pointerDown(canvas, { pointerId: 1, pointerType: "pen", clientX: 10, clientY: 10, pressure: 0.5, button: 0, buttons: 1 });
  fireEvent.pointerMove(canvas, { pointerId: 1, pointerType: "pen", clientX: 30, clientY: 40, pressure: 0.5, buttons: 1 });
  fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: "pen", clientX: 30, clientY: 40 });
}

describe("NOTICE-1 약관 개정 고지 — 통합", () => {
  it("로그인 → Solve 고지 팝업 → 확인했어요 → 마이페이지: 팝업 없음·배너는 결제 안내 위", async () => {
    signInAs("user-a");
    const { router } = renderApp(["/login"]);
    await logInWithEmail();

    const dialog = await screen.findByRole("dialog", { name: NOTICE_TITLE });
    expect(router.state.location.pathname).toBe("/solve/pencilcanvas");
    expect(dialog).toHaveAccessibleDescription(/판매 시작일은 따로 알려 드리고, 그 전까지는 지금처럼 무료로 이용할 수 있습니다\./);
    expect(dialog).toHaveAccessibleDescription(/2027년 1월 22일부터 적용됩니다\./);
    expect(within(dialog).queryByRole("button", { name: "닫기" })).toBeNull();
    // Escape로 닫히지 않는다(DN-8).
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: NOTICE_TITLE })).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "확인했어요" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: NOTICE_TITLE })).toBeNull());
    expect(window.localStorage.getItem("pocketq.notice.ack.user-a.terms-v1.2@3")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "마이페이지" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/mypage"));
    const billingBanner = await screen.findByText(BILLING_MESSAGE);

    expect(screen.queryByRole("dialog", { name: NOTICE_TITLE })).toBeNull();
    const legalBanner = screen.getByText(BANNER_TEXT);
    expect(screen.getByRole("button", { name: "자세히 보기 (새 탭)" })).toBeInTheDocument();
    // 고지 배너가 결제 안내 배너보다 위(DN-9).
    expect(legalBanner.compareDocumentPosition(billingBanner) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("다른 계정은 같은 기기에서도 팝업이 뜬다", async () => {
    window.localStorage.setItem("pocketq.notice.ack.user-a.terms-v1.2@3", "2026-12-23T00:00:00.000Z");
    signInAs("user-b");
    renderApp(["/login"]);
    await logInWithEmail();
    expect(await screen.findByRole("dialog", { name: NOTICE_TITLE })).toBeInTheDocument();
  });

  it("마이페이지로 바로 들어와도 미확인이면 팝업, 배경은 inert", async () => {
    vi.mocked(supabase.auth.getSession).mockResolvedValue({
      data: { session: createPreRevisionSession({ id: "user-c", user_metadata: { grade: "M2" } }) },
      error: null,
    });
    renderApp(["/mypage"]);
    await screen.findByRole("dialog", { name: NOTICE_TITLE });
    expect(screen.getByRole("main")).toHaveAttribute("inert");
    fireEvent.click(screen.getByRole("button", { name: "확인했어요" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: NOTICE_TITLE })).toBeNull());
    expect(screen.getByRole("main")).not.toHaveAttribute("inert");
    expect(screen.getByRole("button", { name: "마이페이지" })).toHaveFocus();
    expect(screen.getByText(BANNER_TEXT)).toBeInTheDocument();
  });

  it.each([
    ["시행 전(12/23)", "2026-12-23T09:00:00+09:00"],
    ["시행 뒤(12/30)", "2026-12-30T09:00:00+09:00"],
  ])("개정 버전(2026-12-30)에 이미 동의한 사용자는 %s Solve·마이페이지 팝업 없음, 배너는 있음(D16)", async (_label, at) => {
    vi.setSystemTime(new Date(at));
    // `createFakeSession` 기본 동의 기록은 개정본 버전(2026-12-30)이다.
    vi.mocked(supabase.auth.getSession).mockResolvedValue({
      data: { session: createFakeSession({ id: "user-latest", user_metadata: { grade: "M2" } }) },
      error: null,
    });
    const { router } = renderApp(["/solve/pencilcanvas"]);
    await screen.findByRole("button", { name: "문제 인식하기" });
    expect(screen.queryByRole("dialog", { name: NOTICE_TITLE })).toBeNull();
    await router.navigate("/mypage");
    await screen.findByText(BILLING_MESSAGE);
    expect(screen.queryByRole("dialog", { name: NOTICE_TITLE })).toBeNull();
    expect(screen.getByText(/유료 서비스 출시·약관 개정 안내/)).toBeInTheDocument();
  });

  it("노출 시작 1초 전에는 Solve 팝업·마이페이지 배너가 없다", async () => {
    vi.setSystemTime(new Date("2026-12-22T17:59:59+09:00"));
    vi.mocked(supabase.auth.getSession).mockResolvedValue({
      data: { session: createPreRevisionSession({ id: "user-d", user_metadata: { grade: "M2" } }) },
      error: null,
    });
    const { router } = renderApp(["/solve/pencilcanvas"]);
    await screen.findByRole("button", { name: "문제 인식하기" });
    expect(screen.queryByRole("dialog", { name: NOTICE_TITLE })).toBeNull();
    await router.navigate("/mypage");
    await screen.findByText(BILLING_MESSAGE);
    expect(screen.queryByText(BANNER_TEXT)).toBeNull();
  });

  it("402 결제 유도 팝업이 고지 팝업보다 먼저 — 402가 뜨면 고지는 뒤로 미루고, 402를 닫으면 고지가 다시 뜬다", async () => {
    vi.mocked(supabase.auth.getSession).mockResolvedValue({
      data: { session: createPreRevisionSession({ id: "user-e", user_metadata: { grade: "M2" } }) },
      error: null,
    });
    vi.mocked(recognizeProblem).mockRejectedValue(
      new ApiError("subscription_required", "무료 이용 기간이 끝났어요.", 402),
    );
    const { container } = renderApp(["/solve/pencilcanvas"]);
    expect(await screen.findByRole("dialog", { name: NOTICE_TITLE })).toBeInTheDocument();

    // 고지가 떠 있는 동안 진행 중이던 요청이 402로 끝난 상황을 만든다(jsdom은 inert 배경에도 이벤트를 보낸다 — 우선순위만 검증).
    await writeProblem(container);
    fireEvent.click(screen.getByRole("button", { name: "문제 인식하기" }));
    expect(await screen.findByRole("dialog", { name: PAYWALL_TITLE })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: NOTICE_TITLE })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    expect(await screen.findByRole("dialog", { name: NOTICE_TITLE })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: PAYWALL_TITLE })).toBeNull();
    // 402로 밀렸을 뿐 확인한 것이 아니다.
    expect(window.localStorage.getItem("pocketq.notice.ack.user-e.terms-v1.2@3")).toBeNull();
  });
});
