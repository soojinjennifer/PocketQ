/**
 * 해외 서버 이용 동의 철회(정책 2026-12 P1b 1번) 라우터 통합 테스트. 실제 `routeConfig` + `createMemoryRouter` + `AuthProvider`를
 * 통과시키고 API 모듈만 mock한다 — 철회 기록 → 상태 다시 읽기 → 풀이 화면 403 팝업 → `/consent/overseas` 이동, 서버 저장 철회 막힘 →
 * `/billing/manage`, 허용 → 삭제 → 로컬 로그아웃 → `/login`이 실제 라우터·가드(`ProtectedRoute`, `RequireProblemInputGuard`)를 거쳐도
 * 맞게 끝나는지 본다(상태 초기화 + navigate 결합 액션은 mock 콜백 테스트로 못 잡는다).
 */
import type { AuthChangeEvent, Session } from "@supabase/supabase-js";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import type { OverseasStorageWithdrawalPreview } from "shared-types";
import type { ConsentStatusResponseDto } from "validation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../shared/api/ApiError";
import type { SolveStreamEvent } from "../shared/api/solveProblem";
import { createFakeSession, type AuthStateListener } from "../test/supabaseTestUtils";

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
vi.mock("../shared/api/consents", () => ({
  fetchMyConsents: vi.fn(),
  recordConsents: vi.fn(),
  requestSignupConsentSync: vi.fn(() => Promise.resolve()),
}));
vi.mock("../shared/api/accountWithdrawal", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/api/accountWithdrawal")>();
  return { ...actual, fetchStorageWithdrawalPreview: vi.fn(), withdrawOverseasStorage: vi.fn() };
});
vi.mock("../shared/api/problemHistory", () => ({
  listProblemHistory: vi.fn(() => Promise.resolve({ items: [] })),
  getProblemHistoryDetail: vi.fn(),
  reopenProblemHistory: vi.fn(),
  bulkDeleteProblemHistory: vi.fn(),
}));
vi.mock("../shared/api/recognizeProblem", () => ({ recognizeProblem: vi.fn() }));
vi.mock("../shared/api/solveProblem", () => ({ solveProblemStream: vi.fn() }));
vi.mock("../shared/api/suggestedQuestions", () => ({
  getSuggestedQuestions: vi.fn().mockResolvedValue({ questions: [] }),
}));
vi.mock("../shared/api/chatMessage", () => ({ sendChatMessage: vi.fn() }));
vi.mock("../shared/api/billingStatus", () => ({ fetchBillingStatus: vi.fn() }));
// 402 결제 유도 팝업은 크레딧 미리보기도 함께 부른다(BILL-12A·12D) — 크레딧 스위치 꺼짐으로 즉시 응답해 기존 BILL-2 형태를 유지한다.
vi.mock("../shared/api/billingCredits", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../shared/api/billingCredits")>()),
  fetchCreditCheckoutPreview: () => Promise.resolve({ available: false }),
}));
vi.mock("../shared/api/billingCheckout", () => ({
  fetchCheckoutPreview: vi.fn(() => Promise.resolve({ available: false })),
  postAgeDeclaration: vi.fn(),
  requestGuardianConsent: vi.fn(),
  fetchGuardianConsentCurrent: vi.fn(),
  startCheckout: vi.fn(),
  confirmCheckout: vi.fn(),
  retryCheckout: vi.fn(),
}));
vi.mock("../shared/api/billingManage", () => ({
  // 구독 관리 화면은 불러오는 중에 머문다(이동만 확인한다).
  fetchBillingSubscription: vi.fn(() => new Promise(() => {})),
  cancelSubscription: vi.fn(),
  undoCancelSubscription: vi.fn(),
  fetchPaymentHistory: vi.fn(() => new Promise(() => {})),
  startCardChange: vi.fn(),
  confirmCardChange: vi.fn(),
}));

const { AuthProvider } = await import("../features/auth/AuthProvider");
const { supabase } = await import("../shared/lib/supabase/client");
const { fetchMyConsents, recordConsents } = await import("../shared/api/consents");
const { fetchStorageWithdrawalPreview, withdrawOverseasStorage } =
  await import("../shared/api/accountWithdrawal");
const { recognizeProblem } = await import("../shared/api/recognizeProblem");
const { solveProblemStream } = await import("../shared/api/solveProblem");
const { fetchBillingStatus } = await import("../shared/api/billingStatus");
const { routeConfig } = await import("./routes");

type Item = ConsentStatusResponseDto["items"][number];

function overseasItem(bundle: "storage" | "ai_processing", action: Item["action"]): Item {
  return {
    consentType: "overseas_transfer",
    bundle,
    action,
    documentVersion: "overseas-transfer-2026-12",
    occurredAt: "2026-12-30T01:00:00.000Z",
  };
}

const NO_REMAINING = { paidCredits: 0, bonusCredits: 0, basicPeriodEnd: null };

let authListeners: AuthStateListener[] = [];
let consentItems: Item[] = [];

function emitAuthChange(event: AuthChangeEvent, session: Session | null) {
  authListeners.forEach((listener) => {
    void listener(event, session);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  authListeners = [];
  consentItems = [overseasItem("storage", "agree"), overseasItem("ai_processing", "agree")];
  vi.mocked(fetchMyConsents).mockImplementation(() =>
    Promise.resolve({ items: [...consentItems] }),
  );
  vi.mocked(recordConsents).mockImplementation((_key, events) => {
    for (const event of events) {
      const bundle = event.scope?.bundle ?? null;
      consentItems = consentItems.filter((item) => item.bundle !== bundle);
      if (bundle) consentItems.push(overseasItem(bundle, event.action));
    }
    return Promise.resolve({ recorded: events.length, duplicate: false });
  });
  vi.mocked(fetchBillingStatus).mockResolvedValue({
    entitlement: "open_promo",
    canUseAi: true,
    freeAccessEndAt: null,
    trialEndsAt: null,
    openPromoEndAt: "2026-12-29T15:00:00.000Z",
    notice: null,
    subscription: null,
    serverNow: "2026-12-20T03:00:00.000Z",
    checkoutAvailable: false,
  });
  vi.mocked(supabase.auth.onAuthStateChange).mockImplementation((callback) => {
    authListeners.push(callback);
    return { data: { subscription: { id: "s", callback: () => {}, unsubscribe: vi.fn() } } };
  });
  vi.mocked(supabase.auth.signOut).mockImplementation(() => {
    emitAuthChange("SIGNED_OUT", null);
    return Promise.resolve({ error: null });
  });
  vi.mocked(supabase.auth.getSession).mockResolvedValue({
    data: { session: createFakeSession({ user_metadata: { nickname: "새싹", grade: "M2" } }) },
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderApp(initialEntries: string[]) {
  const router = createMemoryRouter(routeConfig, { initialEntries });
  const { container } = render(
    <AuthProvider>
      <RouterProvider router={router} />
    </AuthProvider>,
  );
  return { router, container };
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

async function openManageFromSettings(router: ReturnType<typeof renderApp>["router"]) {
  const row = await screen.findByRole("link", { name: /^해외 서버 이용 동의/ });
  fireEvent.click(row);
  await waitFor(() => expect(router.state.location.pathname).toBe("/settings/overseas-consent"));
  return screen.findByRole("heading", { level: 1, name: "해외 서버 이용 동의" });
}

describe("해외 서버 이용 동의 철회 — 라우터 통합", () => {
  it("설정 행(모두 동의) → 관리 화면 → AI 처리 철회 → 풀이 화면 인식 403 → 동의 팝업 → /consent/overseas", async () => {
    const { router, container } = renderApp(["/settings"]);

    expect(
      await screen.findByRole("link", { name: "해외 서버 이용 동의 모두 동의" }),
    ).toHaveAttribute("href", "/settings/overseas-consent");
    await openManageFromSettings(router);

    const withdraw = await screen.findByRole("button", { name: "철회하기" });
    fireEvent.click(withdraw);
    const confirm = screen.getByRole("alertdialog", {
      name: "AI 풀이 요청 처리 동의를 철회할까요?",
    });
    expect(within(confirm).getByRole("button", { name: "취소" })).toHaveFocus();
    fireEvent.click(within(confirm).getByRole("button", { name: "철회하기" }));

    expect(await screen.findByText("AI 풀이 요청 처리 동의를 철회했어요.")).toBeInTheDocument();
    expect(recordConsents).toHaveBeenCalledTimes(1);
    expect(vi.mocked(recordConsents).mock.calls[0]?.[1]).toEqual([
      {
        consentType: "overseas_transfer",
        documentVersion: "overseas-transfer-2026-12",
        action: "withdraw",
        scope: { bundle: "ai_processing" },
      },
    ]);
    // 철회 버튼이 동의 링크로 바뀌고, 초점은 AI 묶음 제목으로 간다.
    expect(screen.queryByRole("button", { name: "철회하기" })).toBeNull();
    expect(screen.getByRole("link", { name: "동의하러 가기" })).toHaveAttribute(
      "href",
      "/consent/overseas?returnTo=%2Fsettings%2Foverseas-consent",
    );
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 3, name: /^AI 풀이 요청 처리/ })).toHaveFocus(),
    );

    // 설정으로 돌아가면 행 값이 "AI 미동의"다.
    fireEvent.click(screen.getByRole("link", { name: /설정/ }));
    expect(
      await screen.findByRole("link", { name: "해외 서버 이용 동의 AI 미동의" }),
    ).toBeInTheDocument();

    // 서버가 AI 경로를 403으로 막는다(어댑터 호출 전).
    vi.mocked(recognizeProblem).mockRejectedValue(
      new ApiError("overseas_consent_required", "동의가 필요해요", 403, {
        reason: "withdrawn",
        bundle: "ai_processing",
      }),
    );
    await act(async () => {
      await router.navigate("/solve/pencilcanvas");
    });
    await writeProblem(container);
    fireEvent.click(screen.getByRole("button", { name: "문제 인식하기" }));

    const modal = await screen.findByRole("alertdialog", {
      name: "해외 서버 이용 동의가 필요해요",
    });
    expect(screen.queryByText("문제를 인식하지 못했습니다")).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Basic 구독이 필요해요" })).toBeNull();
    expect(within(modal).getByRole("button", { name: "동의하러 가기" })).toHaveFocus();
    fireEvent.click(within(modal).getByRole("button", { name: "동의하러 가기" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/consent/overseas"));
    expect(router.state.location.search).toBe("?returnTo=%2Fsolve%2Fpencilcanvas");
    expect(
      await screen.findByRole("heading", { level: 2, name: "개인정보 국외 이전 동의" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/마이페이지 › 설정 › 해외 서버 이용 동의에서 철회/),
    ).toBeInTheDocument();

    // P3-4: 이미 동의한 서버 저장은 "동의함", AI 처리만 고른다. 헤더 뒤로 가기·결과 버튼은 풀이 화면으로 돌아간다.
    expect(screen.getByRole("link", { name: /문제 풀기/ })).toHaveAttribute(
      "href",
      "/solve/pencilcanvas",
    );
    const aiBox = await screen.findByRole("checkbox", { name: /^AI 풀이 요청 처리/ });
    expect(screen.queryByRole("checkbox", { name: /^계정·학습 기록 저장/ })).toBeNull();
    expect(screen.getByRole("listitem")).toHaveTextContent("동의함");
    fireEvent.click(aiBox);
    fireEvent.click(screen.getByRole("button", { name: "동의하고 저장" }));
    fireEvent.click(await screen.findByRole("button", { name: "문제 풀기 화면으로" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/solve/pencilcanvas"));
    expect(await screen.findByRole("button", { name: "문제 인식하기" })).toBeInTheDocument();
    expect(consentItems.find((item) => item.bundle === "ai_processing")?.action).toBe("agree");
  });

  it("AI 처리 철회가 실패하면 초점은 제목이 아니라 철회 버튼으로 돌아가고 오류를 보인다(P3-2)", async () => {
    vi.mocked(recordConsents).mockRejectedValueOnce(new Error("down"));
    renderApp(["/settings/overseas-consent"]);
    fireEvent.click(await screen.findByRole("button", { name: "철회하기" }));
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "철회하기" }),
    );
    expect(await screen.findByText("철회하지 못했어요. 다시 시도해 주세요.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "철회하기" })).toHaveFocus());
    expect(screen.getByRole("heading", { level: 3, name: /^AI 풀이 요청 처리/ })).not.toHaveFocus();
  });

  it("403 팝업 '닫기'는 INPUT 단계와 필기를 그대로 둔다(/camera로 튕기지 않음)", async () => {
    vi.mocked(recognizeProblem).mockRejectedValue(
      new ApiError("overseas_consent_required", "동의가 필요해요", 403, {
        reason: "declined",
        bundle: "ai_processing",
      }),
    );
    const { router, container } = renderApp(["/solve/pencilcanvas"]);
    await writeProblem(container);
    fireEvent.click(screen.getByRole("button", { name: "문제 인식하기" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "닫기" }),
    );

    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(router.state.location.pathname).toBe("/solve/pencilcanvas");
    expect(screen.getByRole("button", { name: "문제 인식하기" })).not.toBeDisabled();
  });

  it("landscape: 아직 못 풀겠어요 → solve 403(스트림 열기 전) → 동의 팝업(오류 팝업·결제 팝업 없음) → /consent/overseas", async () => {
    vi.mocked(recognizeProblem).mockResolvedValue({
      problemId: "problem-1",
      recognizedText: "x+1=2",
      recognizedLatex: null,
      createdAt: "2026-12-30T00:00:00.000Z",
    });
    async function* failsBeforeOpen(): AsyncGenerator<SolveStreamEvent> {
      await Promise.resolve();
      yield* [];
      throw new ApiError("overseas_consent_required", "동의가 필요해요", 403, {
        reason: "withdrawn",
        bundle: "storage",
      });
    }
    vi.mocked(solveProblemStream).mockImplementation(() => failsBeforeOpen());
    const { router, container } = renderApp(["/solve/pencilcanvas"]);
    await writeProblem(container);
    fireEvent.click(screen.getByRole("button", { name: "문제 인식하기" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "아직 못 풀겠어요" })).not.toBeDisabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "아직 못 풀겠어요" }));

    const modal = await screen.findByRole("alertdialog", {
      name: "해외 서버 이용 동의가 필요해요",
    });
    expect(router.state.location.pathname).toBe("/solve/landscape");
    expect(screen.queryByText("풀이를 만들지 못했습니다")).toBeNull();
    fireEvent.click(within(modal).getByRole("button", { name: "동의하러 가기" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/consent/overseas"));
  });

  it("서버 저장 철회 막힘(토스 이용 기간) → 서버 문구 + '구독 관리로' → /billing/manage, 삭제 요청 없음", async () => {
    vi.mocked(fetchStorageWithdrawalPreview).mockResolvedValue({
      allowed: false,
      blocker: "toss_paid_period",
      message:
        "Basic 이용 기간이 남아 있어요. 결제 관리에서 해지·환불을 먼저 마친 뒤 다시 시도해 주세요.",
      notices: [],
      remaining: { paidCredits: 0, bonusCredits: 0, basicPeriodEnd: "2027-01-29T15:00:00.000Z" },
    } satisfies OverseasStorageWithdrawalPreview);
    const { router } = renderApp(["/settings"]);
    await openManageFromSettings(router);

    fireEvent.click(await screen.findByRole("button", { name: "철회하고 계정 삭제" }));
    const dialog = await screen.findByRole("dialog", { name: "지금은 철회할 수 없어요" });
    expect(within(dialog).getByText(/Basic 이용 기간이 남아 있어요/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "닫기" })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole("button", { name: "구독 관리로" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/billing/manage"));
    expect(withdrawOverseasStorage).not.toHaveBeenCalled();
    expect(supabase.auth.signOut).not.toHaveBeenCalled();
  });

  it("Apple 구독 막힘은 이동 버튼 없이 닫기만 둔다", async () => {
    vi.mocked(fetchStorageWithdrawalPreview).mockResolvedValue({
      allowed: false,
      blocker: "apple_subscription",
      message: "App Store 구독 기간이 남아 있어요.",
      notices: [],
      remaining: NO_REMAINING,
    });
    renderApp(["/settings/overseas-consent"]);
    fireEvent.click(await screen.findByRole("button", { name: "철회하고 계정 삭제" }));
    const dialog = await screen.findByRole("dialog", { name: "지금은 철회할 수 없어요" });
    expect(within(dialog).queryByRole("button", { name: "구독 관리로" })).toBeNull();
    // X(aria-label 닫기)와 아래 "닫기" 버튼 — 아래 버튼으로 닫는다.
    const closeButtons = within(dialog).getAllByRole("button", { name: "닫기" });
    expect(closeButtons).toHaveLength(2);
    fireEvent.click(closeButtons[1] ?? dialog);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("허용 → 탈퇴 전 고지(보너스 크레딧) → 철회하고 삭제하기 → 로컬 로그아웃 → /login(replace)", async () => {
    vi.mocked(fetchStorageWithdrawalPreview).mockResolvedValue({
      allowed: true,
      blocker: null,
      message: "해외 서버 저장 동의를 철회하면 계정과 학습 기록이 모두 삭제되고 되돌릴 수 없어요.",
      notices: [],
      remaining: { paidCredits: 0, bonusCredits: 30, basicPeriodEnd: null },
    });
    vi.mocked(withdrawOverseasStorage).mockResolvedValue(undefined);
    const { router } = renderApp(["/settings"]);
    await openManageFromSettings(router);

    fireEvent.click(await screen.findByRole("button", { name: "철회하고 계정 삭제" }));
    const dialog = await screen.findByRole("dialog", {
      name: "동의를 철회하고 계정을 삭제할까요?",
    });
    expect(within(dialog).getByRole("button", { name: "닫기" })).toHaveFocus();
    expect(
      within(dialog).getByText("남은 보너스 크레딧 30개는 계정과 함께 사라져요."),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/결제·환불·동의 기록은 법령에 따라/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "철회하고 삭제하기" }));

    expect(await screen.findByRole("button", { name: "이메일로 계속하기" })).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    expect(router.state.historyAction).toBe("REPLACE");
    expect(withdrawOverseasStorage).toHaveBeenCalledTimes(1);
    expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: "local" });
    // P2-2: 로그인 화면이 삭제 완료를 한 번 알린다(state는 바로 지워 새로고침으로 다시 뜨지 않는다).
    const notice = await screen.findByRole("dialog", { name: "계정이 삭제됐어요" });
    await waitFor(() => expect(router.state.location.state).toBeNull());
    fireEvent.click(within(notice).getByRole("button", { name: "확인" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "계정이 삭제됐어요" })).toBeNull(),
    );
  });

  it("설정 '계정 삭제(탈퇴)' → 같은 삭제 흐름(미리보기 → 확인) → /login '계정이 삭제됐어요'", async () => {
    vi.mocked(fetchStorageWithdrawalPreview).mockResolvedValue({
      allowed: true,
      blocker: null,
      message: "계정을 삭제하면 되돌릴 수 없어요.",
      notices: [],
      remaining: NO_REMAINING,
    });
    vi.mocked(withdrawOverseasStorage).mockResolvedValue(undefined);
    const { router } = renderApp(["/settings"]);

    fireEvent.click(await screen.findByRole("button", { name: "계정 삭제(탈퇴)" }));
    const dialog = await screen.findByRole("dialog", { name: "계정을 삭제할까요?" });
    expect(
      within(dialog).getByText("계정을 삭제하면 해외 서버 저장 동의도 함께 철회돼요."),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "닫기" })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole("button", { name: "삭제하기" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    expect(await screen.findByRole("dialog", { name: "계정이 삭제됐어요" })).toBeInTheDocument();
    expect(withdrawOverseasStorage).toHaveBeenCalledTimes(1);
    expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("설정 '계정 삭제(탈퇴)'를 닫으면 초점이 그 행으로 돌아온다", async () => {
    vi.mocked(fetchStorageWithdrawalPreview).mockResolvedValue({
      allowed: true,
      blocker: null,
      message: "m",
      notices: [],
      remaining: NO_REMAINING,
    });
    renderApp(["/settings"]);
    const row = await screen.findByRole("button", { name: "계정 삭제(탈퇴)" });
    row.focus();
    fireEvent.click(row);
    const dialog = await screen.findByRole("dialog", { name: "계정을 삭제할까요?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(row).toHaveFocus());
  });

  it("환불 진행 중·유상 크레딧이 남은 회원도 삭제할 수 있다 — 서버 고지 + 남은 크레딧을 탈퇴 전 고지로 보인다(약관 제11조 3항)", async () => {
    vi.mocked(fetchStorageWithdrawalPreview).mockResolvedValue({
      allowed: true,
      blocker: null,
      message: "삭제하면 되돌릴 수 없어요.",
      notices: [
        {
          code: "refund_in_progress",
          message: "진행 중인 환불이 있어요. 탈퇴해도 환불은 계속 처리돼요.",
        },
        {
          code: "paid_credits_remaining",
          message: "남은 유상 크레딧은 개인정보 보호책임자 이메일로 환불을 요청할 수 있어요.",
        },
      ],
      remaining: { paidCredits: 120, bonusCredits: 0, basicPeriodEnd: null },
    });
    vi.mocked(withdrawOverseasStorage).mockResolvedValue(undefined);
    const { router } = renderApp(["/settings/overseas-consent"]);

    fireEvent.click(await screen.findByRole("button", { name: "철회하고 계정 삭제" }));
    const dialog = await screen.findByRole("dialog", {
      name: "동의를 철회하고 계정을 삭제할까요?",
    });
    expect(within(dialog).getByText("삭제하기 전에 확인해 주세요")).toBeInTheDocument();
    expect(
      within(dialog).getByText("진행 중인 환불이 있어요. 탈퇴해도 환불은 계속 처리돼요."),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(/개인정보 보호책임자 이메일로 환불을 요청/),
    ).toBeInTheDocument();
    expect(within(dialog).getByText("남은 유상 크레딧 120개")).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "구독 관리로" })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "철회하고 삭제하기" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    expect(withdrawOverseasStorage).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("dialog", { name: "계정이 삭제됐어요" })).toBeInTheDocument();
  });

  it("삭제가 실패(500)하면 같은 카드에 오류, 다시 누르면 같은 멱등 키로 재시도한다", async () => {
    vi.mocked(fetchStorageWithdrawalPreview).mockResolvedValue({
      allowed: true,
      blocker: null,
      message: "삭제돼요.",
      notices: [],
      remaining: NO_REMAINING,
    });
    vi.mocked(withdrawOverseasStorage)
      .mockRejectedValueOnce(new ApiError("internal_error", "계정을 삭제하지 못했어요.", 500))
      .mockResolvedValueOnce(undefined);
    const { router } = renderApp(["/settings/overseas-consent"]);

    fireEvent.click(await screen.findByRole("button", { name: "철회하고 계정 삭제" }));
    const dialog = await screen.findByRole("dialog", {
      name: "동의를 철회하고 계정을 삭제할까요?",
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "철회하고 삭제하기" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "계정을 삭제하지 못했어요. 다시 시도해 주세요.",
    );
    expect(supabase.auth.signOut).not.toHaveBeenCalled();
    // P3-1: 실패 뒤 초점은 다시 누를 삭제 버튼에 있다(body로 빠지지 않는다).
    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "철회하고 삭제하기" })).toHaveFocus(),
    );

    fireEvent.click(within(dialog).getByRole("button", { name: "철회하고 삭제하기" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    const keys = vi.mocked(withdrawOverseasStorage).mock.calls.map(([key]) => key);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it("미리보기 뒤 첫 결제가 시작돼 409 withdrawal_blocked(payment_in_progress)면 막힘 화면(닫기만)으로 바뀐다", async () => {
    vi.mocked(fetchStorageWithdrawalPreview).mockResolvedValue({
      allowed: true,
      blocker: null,
      message: "삭제돼요.",
      notices: [],
      remaining: NO_REMAINING,
    });
    vi.mocked(withdrawOverseasStorage).mockRejectedValue(
      new ApiError(
        "withdrawal_blocked",
        "첫 결제를 처리하고 있어요. 결과가 나온 뒤 다시 시도해 주세요.",
        409,
        {
          reason: "payment_in_progress",
        },
      ),
    );
    renderApp(["/settings/overseas-consent"]);
    fireEvent.click(await screen.findByRole("button", { name: "철회하고 계정 삭제" }));
    fireEvent.click(
      within(
        await screen.findByRole("dialog", { name: "동의를 철회하고 계정을 삭제할까요?" }),
      ).getByRole("button", {
        name: "철회하고 삭제하기",
      }),
    );

    const blocked = await screen.findByRole("dialog", { name: "지금은 철회할 수 없어요" });
    expect(
      within(blocked).getByText("첫 결제를 처리하고 있어요. 결과가 나온 뒤 다시 시도해 주세요."),
    ).toBeInTheDocument();
    expect(within(blocked).queryByRole("button", { name: "구독 관리로" })).toBeNull();
    expect(within(blocked).getAllByRole("button", { name: "닫기" })).toHaveLength(2);
    expect(supabase.auth.signOut).not.toHaveBeenCalled();
  });

  it("동의 기록이 없는 기존 회원: 설정 값 '동의 필요', 관리 화면 AI 묶음은 '동의 기록 없음' + 동의 링크", async () => {
    consentItems = [];
    const { router } = renderApp(["/settings"]);
    expect(
      await screen.findByRole("link", { name: "해외 서버 이용 동의 동의 필요" }),
    ).toBeInTheDocument();
    await openManageFromSettings(router);
    // P3-3: 철회할 저장 동의가 없으니 라벨은 "동의하지 않고 계정 삭제".
    await screen.findByRole("button", { name: "동의하지 않고 계정 삭제" });
    expect(screen.queryByRole("button", { name: "철회하고 계정 삭제" })).toBeNull();
    expect(screen.getAllByText("동의 기록 없음")).toHaveLength(2);
    expect(screen.getByRole("link", { name: "동의하러 가기" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "철회하기" })).toBeNull();
  });

  it("조회 실패면 철회 버튼 없이 오류 + 다시 시도", async () => {
    vi.mocked(fetchMyConsents).mockRejectedValueOnce(new Error("down"));
    renderApp(["/settings/overseas-consent"]);
    expect(
      await screen.findByText("동의 상태를 불러오지 못했어요. 다시 시도해 주세요."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "철회하고 계정 삭제" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(await screen.findByRole("button", { name: "철회하기" })).toBeInTheDocument();
  });
});
