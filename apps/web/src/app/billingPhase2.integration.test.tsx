import type { AuthChangeEvent, Session } from "@supabase/supabase-js";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import type {
  BillingStatusResponse,
  CheckoutPreviewOpen,
  CheckoutPreviewResponse,
  GuardianConsentCurrentResponse,
  GuardianConsentView,
} from "shared-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "../features/auth/AuthProvider";
import { supabase } from "../shared/lib/supabase/client";
import { createFakeSession, type AuthStateListener } from "../test/supabaseTestUtils";
import { routeConfig } from "./routes";

/**
 * 결제 Phase 2 웹 통합 테스트(계획 "테스트 — 웹 통합"). 메모리 라우터 + 실제 `routeConfig` + `AuthProvider`를 통과시키고
 * API 모듈만 mock한다(실제 토스·Supabase 호출 없음).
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

vi.mock("../shared/api/problemHistory", () => ({
  listProblemHistory: vi.fn(() => Promise.resolve({ items: [] })),
  getProblemHistoryDetail: vi.fn(),
  reopenProblemHistory: vi.fn(),
  bulkDeleteProblemHistory: vi.fn(),
}));

vi.mock("../shared/api/billingStatus", () => ({ fetchBillingStatus: vi.fn() }));

vi.mock("../shared/api/billingCheckout", () => ({
  fetchCheckoutPreview: vi.fn(),
  postAgeDeclaration: vi.fn(),
  requestGuardianConsent: vi.fn(),
  fetchGuardianConsentCurrent: vi.fn(),
  startCheckout: vi.fn(),
  confirmCheckout: vi.fn(),
  retryCheckout: vi.fn(),
}));

// 결제 Phase 3-1: 설정 화면이 구독 관리 정보를 함께 조회한다 — 2단계 테스트는 "구독 이력 없음"으로 고정(실제 네트워크 호출 없음).
vi.mock("../shared/api/billingManage", () => ({
  fetchBillingSubscription: vi.fn(() =>
    Promise.resolve({
      provider: null,
      status: null,
      planName: null,
      amount: null,
      currentPeriodEnd: null,
      currentPeriodLastDay: null,
      nextBillingDate: null,
      usableUntilDate: null,
      cancelScheduled: false,
      canUndoCancel: false,
      card: null,
      cardStatus: null,
      pastDue: null,
      guardian: null,
      actions: { cancel: false, undoCancel: false, changeCard: false, retry: false, manageInAppStore: false },
      notice: null,
      recentPayments: [],
    }),
  ),
  cancelSubscription: vi.fn(),
  undoCancelSubscription: vi.fn(),
  fetchPaymentHistory: vi.fn(),
  startCardChange: vi.fn(),
  confirmCardChange: vi.fn(),
}));

vi.mock("../shared/api/guardianConsent", () => ({
  fetchGuardianConsentView: vi.fn(),
  decideGuardianConsent: vi.fn(),
  revokeGuardianConsent: vi.fn(),
}));

const requestBillingAuth = vi.fn<() => Promise<void>>();
vi.mock("../features/billing/tossSdk", () => ({
  TOSS_SDK_URL: "https://js.tosspayments.com/v2/standard",
  loadTossPayments: vi.fn(() => Promise.resolve({ payment: () => ({ requestBillingAuth }) })),
}));

const { fetchBillingStatus } = await import("../shared/api/billingStatus");
const billing = await import("../shared/api/billingCheckout");
const guardianApi = await import("../shared/api/guardianConsent");
const { loadTossPayments } = await import("../features/billing/tossSdk");

const SUCCESS_URL =
  "/billing/checkout/success?checkoutId=chk-1&authKey=auth-abc&customerKey=cust-1";

function statusOf(overrides: Partial<BillingStatusResponse>): BillingStatusResponse {
  return {
    entitlement: "expired",
    canUseAi: false,
    freeAccessEndAt: "2026-12-29T15:00:00.000Z",
    trialEndsAt: null,
    openPromoEndAt: "2026-12-29T15:00:00.000Z",
    notice: { kind: "expired", message: "무료 체험이 종료되었어요. Basic으로 학습을 이어가세요." },
    subscription: null,
    serverNow: "2026-12-30T03:00:00.000Z",
    ...overrides,
  };
}

const OPEN_PREVIEW: CheckoutPreviewOpen = {
  available: true,
  blocker: null,
  ageDeclaration: "adult_19_plus",
  plan: { id: "basic_monthly", name: "Basic", amount: 27000, interval: "month" },
  todayAmount: 27000,
  nextBillingDate: "2027-01-29",
  anchorDay: 30,
  termsVersion: "v1.2",
  refundPolicyVersion: "r1",
  refundNotice: "결제 후 7일 이내 미사용 시 전액 환불",
  refundPolicyUrl: "https://example.test/refund",
  freeAccessNotice: { willForfeit: false, freeAccessEndAt: null, message: null },
  retry: null,
  otherProvider: null,
};

const GUARDIAN_VIEW: GuardianConsentView = {
  state: "pending",
  service: "수풀잉",
  studentNickname: "새싹",
  studentEmailMasked: "st****@example.com",
  plan: { name: "Basic", amount: 27000, interval: "month" },
  paymentMethods: ["card", "app_store"],
  cancelGuide: "마이페이지 > 설정에서 해지할 수 있어요.",
  refundNotice: "결제 후 7일 이내 미사용 시 전액 환불",
  refundPolicyUrl: null,
  termsVersion: "v1.2",
  minorContractNotice: "보호자 동의를 받은 계약은 미성년자라는 이유로 취소할 수 없어요.",
  guardianNameMasked: "김*수",
};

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

function renderApp(initialEntries: string[], { strict = false }: { strict?: boolean } = {}) {
  const router = createMemoryRouter(routeConfig, { initialEntries });
  const tree = (
    <AuthProvider>
      <RouterProvider router={router} />
    </AuthProvider>
  );
  render(strict ? <StrictMode>{tree}</StrictMode> : tree);
  return router;
}

function setScreen(width: number, height: number) {
  Object.defineProperty(window.screen, "width", { configurable: true, value: width });
  Object.defineProperty(window.screen, "height", { configurable: true, value: height });
}

beforeEach(() => {
  vi.clearAllMocks();
  // mockResolvedValueOnce 대기열이 다음 테스트로 넘어가지 않게 한다.
  vi.mocked(billing.confirmCheckout).mockReset();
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
  requestBillingAuth.mockResolvedValue(undefined);
  vi.mocked(fetchBillingStatus).mockResolvedValue(statusOf({ checkoutAvailable: true }));
  vi.mocked(billing.fetchCheckoutPreview).mockResolvedValue(OPEN_PREVIEW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("결제 Phase 2 — 웹 통합", () => {
  it("MyPage 설정 → /settings → 구독 신청 → 연령 → 신청 화면, 동의 두 개 전에는 결제 버튼 비활성 → 카드 등록창", async () => {
    startWith(createFakeSession({ user_metadata: { nickname: "새싹", grade: "H1" } }));
    let declared = false;
    vi.mocked(billing.fetchCheckoutPreview).mockImplementation(() =>
      Promise.resolve<CheckoutPreviewResponse>(
        declared
          ? OPEN_PREVIEW
          : { ...OPEN_PREVIEW, blocker: "age_declaration_required", ageDeclaration: null },
      ),
    );
    vi.mocked(billing.postAgeDeclaration).mockImplementation(() => {
      declared = true;
      return Promise.resolve({
        declaration: "adult_19_plus",
        declaredAt: "2026-12-30T03:00:00.000Z",
      });
    });
    vi.mocked(billing.startCheckout).mockResolvedValue({
      checkoutId: "chk-1",
      customerKey: "cust-1",
      clientKey: "test_ck_x",
      successUrl: "https://app.test/billing/checkout/success?checkoutId=chk-1",
      failUrl: "https://app.test/billing/checkout/fail?checkoutId=chk-1",
    });

    const router = renderApp(["/mypage"]);

    // 체험 종료 + 결제 열림 → 배너에 서버 금액 CTA.
    expect(
      await screen.findByRole("button", { name: "월 27,000원으로 시작하기" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("link", { name: "설정" }));
    expect(await screen.findByRole("heading", { level: 1, name: "설정" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/settings");
    // BILL-10A~E: 헤더는 로고 + "‹ 마이페이지" 한 행(header landmark 안), 탭 없음.
    expect(within(screen.getByRole("banner")).getByRole("link", { name: "마이페이지" })).toHaveAttribute("href", "/mypage");
    expect(screen.queryByRole("button", { name: "마이페이지" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "문제풀기" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "로그아웃" })).toBeInTheDocument();

    fireEvent.click(await screen.findByRole("link", { name: /^구독 신청 Basic 월 27,000원$/ }));
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "구독을 시작하기 전에 나이를 확인할게요",
      }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/billing/subscribe");

    const next = screen.getByRole("button", { name: "다음" });
    expect(next).toBeDisabled();
    const group = screen.getByRole("radiogroup", {
      name: "구독을 시작하기 전에 나이를 확인할게요",
    });
    for (const radio of within(group).getAllByRole("radio")) expect(radio).not.toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: /^만 19세 이상이에요/ }));
    expect(next).toBeEnabled();
    fireEvent.click(next);

    expect(
      await screen.findByRole("heading", { level: 3, name: "Basic 구독 신청" }),
    ).toBeInTheDocument();
    expect(billing.postAgeDeclaration).toHaveBeenCalledWith("adult_19_plus");
    expect(screen.getByText("2027년 1월 29일", { selector: "dd" })).toBeInTheDocument();

    const pay = screen.getByRole("button", { name: "동의하고 카드 등록·결제하기" });
    const recurring = screen.getByRole("checkbox", {
      name: "(필수) 정기결제(자동결제)에 동의합니다",
    });
    const terms = screen.getByRole("checkbox", { name: "(필수) 이용약관·환불정책에 동의합니다 (v1.2)" });
    expect(recurring).not.toBeChecked();
    expect(terms).not.toBeChecked();
    // 정책 2026-12 P1b 5번: 결제 동의 약관 링크는 날짜와 관계없이 개정 약관 v1.2 전문.
    expect(screen.getByRole("link", { name: "이용약관 보기 (새 탭)" })).toHaveAttribute("href", "/terms-v1.2.html");
    expect(pay).toBeDisabled();
    fireEvent.click(recurring);
    expect(pay).toBeDisabled();
    fireEvent.click(terms);
    expect(pay).toBeEnabled();

    fireEvent.click(pay);
    await waitFor(() => expect(requestBillingAuth).toHaveBeenCalledTimes(1));
    expect(billing.startCheckout).toHaveBeenCalledTimes(1);
    expect(billing.startCheckout).toHaveBeenCalledWith({
      planId: "basic_monthly",
      agreeRecurring: true,
      agreeTermsRefund: true,
      shownNextBillingDate: "2027-01-29",
    });
    expect(loadTossPayments).toHaveBeenCalledWith("test_ck_x");
    expect(requestBillingAuth).toHaveBeenCalledWith({
      method: "CARD",
      successUrl: "https://app.test/billing/checkout/success?checkoutId=chk-1",
      failUrl: "https://app.test/billing/checkout/fail?checkoutId=chk-1",
    });
  });

  it("결제 닫힘이면 MyPage CTA와 설정의 구독 신청 행이 없고, 구독 신청 화면은 unavailable", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    vi.mocked(fetchBillingStatus).mockResolvedValue(statusOf({ checkoutAvailable: false }));
    vi.mocked(billing.fetchCheckoutPreview).mockResolvedValue({ available: false });

    renderApp(["/mypage"]);
    expect(
      await screen.findByText("무료 체험이 종료되었어요. Basic으로 학습을 이어가세요."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /원으로 시작하기/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("link", { name: "설정" }));
    expect(await screen.findByText("이용 종료")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^구독 신청/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/^구독 신청/)).not.toBeInTheDocument();
    // 닫힘이면 미리보기도 부르지 않는다.
    expect(billing.fetchCheckoutPreview).not.toHaveBeenCalled();
  });

  it("결제 닫힘에서 /billing/subscribe로 직접 오면 신청 UI 없이 안내만", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    vi.mocked(billing.fetchCheckoutPreview).mockResolvedValue({ available: false });

    renderApp(["/billing/subscribe"]);
    expect(
      await screen.findByRole("heading", { level: 1, name: "지금은 구독을 신청할 수 없어요" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "동의하고 카드 등록·결제하기" }),
    ).not.toBeInTheDocument();
  });

  it("만 19세 미만(guardian_verification_unavailable)이면 보호자 입력·결제 UI 없이 안내 + '마이페이지로'", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    vi.mocked(billing.fetchCheckoutPreview).mockResolvedValue({
      ...OPEN_PREVIEW,
      blocker: "guardian_verification_unavailable",
      ageDeclaration: "minor_under_19",
    });

    const router = renderApp(["/billing/subscribe"]);
    expect(
      await screen.findByRole("heading", { level: 1, name: "만 19세 미만은 지금 구독할 수 없어요" }),
    ).toBeInTheDocument();
    expect(screen.getByText("보호자 본인확인 절차가 준비되면 보호자 동의를 받아 결제할 수 있어요.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "보호자 동의를 요청해 주세요" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("보호자 이름")).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(billing.requestGuardianConsent).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "마이페이지로" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/mypage"));
  });

  it("success URL 직접 진입(StrictMode) → confirm 1회 → 성공 모달 → 문제 풀기", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    vi.mocked(billing.confirmCheckout).mockResolvedValue({
      outcome: "succeeded",
      subscription: { currentPeriodEnd: "2027-01-29T15:00:00.000Z", nextBillingDate: "2027-01-29" },
      card: { company: "신한", numberMasked: "****123*" },
    });

    renderApp([SUCCESS_URL], { strict: true });

    const dialog = await screen.findByRole("dialog", { name: "Basic 구독이 시작되었어요" });
    expect(dialog).toHaveTextContent("다음 결제일은 2027년 1월 29일이에요.");
    expect(billing.confirmCheckout).toHaveBeenCalledTimes(1);
    expect(billing.confirmCheckout).toHaveBeenCalledWith({
      checkoutId: "chk-1",
      authKey: "auth-abc",
      customerKey: "cust-1",
    });
    expect(screen.getByRole("button", { name: "문제 풀기" })).toHaveFocus();
  });

  it("processing이면 같은 authKey로 3초 간격 재확인 → succeeded", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    vi.mocked(billing.confirmCheckout)
      .mockResolvedValueOnce({ outcome: "processing" })
      .mockResolvedValueOnce({ outcome: "processing" })
      .mockResolvedValueOnce({
        outcome: "succeeded",
        subscription: { currentPeriodEnd: "x", nextBillingDate: "2027-01-29" },
      });

    renderApp([SUCCESS_URL]);

    // 7A: 구독 결제 틀(배경, 헤더 포함 inert) 위 X 없는 처리 중 팝업.
    const dialog = await screen.findByRole("dialog", { name: "결제를 확인하고 있어요" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveClass("text-center");
    expect(within(dialog).getByRole("heading", { level: 2, name: "결제를 확인하고 있어요" })).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "닫기" })).not.toBeInTheDocument();
    expect(dialog).toHaveFocus();
    // 로고는 Figma `Logo`(223:311) 76 타일 그대로 — 공통 Logo size="large".
    expect(within(dialog).getByAltText("수풀잉 로고").parentElement).toHaveStyle({ width: "76px", height: "76px" });
    const background = screen.getByRole("heading", { level: 1, name: "구독 결제" });
    expect(screen.getByRole("heading", { level: 2, name: "구독 관리" })).toBeInTheDocument();
    expect(background.closest("main")).toHaveAttribute("inert");
    expect(screen.getByRole("banner")).toHaveAttribute("inert");
    expect(within(screen.getByRole("banner")).getByRole("link", { name: /설정/ })).toHaveAttribute("href", "/settings");
    // 알림은 팝업 설명 한 곳만(로고는 aria-hidden 래퍼 안), aria-busy 없음.
    const status = screen.getByRole("status");
    expect(dialog).toContainElement(status);
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status).not.toHaveAttribute("aria-busy");
    expect(status).toHaveTextContent("화면을 닫지 말고 잠시만 기다려 주세요.");
    expect(dialog).toHaveAccessibleDescription("화면을 닫지 말고 잠시만 기다려 주세요.");
    expect(within(dialog).getByRole("button", { name: "동의하고 카드 등록·결제하기" })).toBeDisabled();
    await waitFor(() => expect(billing.confirmCheckout).toHaveBeenCalledTimes(1));
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    await waitFor(() => expect(billing.confirmCheckout).toHaveBeenCalledTimes(2));
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    expect(
      await screen.findByRole("dialog", { name: "Basic 구독이 시작되었어요" }),
    ).toBeInTheDocument();
    // 7B도 같은 배경 위, 처리 중 팝업은 사라진다.
    expect(screen.queryByRole("dialog", { name: "결제를 확인하고 있어요" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "구독 결제" }).closest("main")).toHaveAttribute("inert");
    expect(billing.confirmCheckout).toHaveBeenCalledTimes(3);
    for (const call of vi.mocked(billing.confirmCheckout).mock.calls) {
      expect(call[0]).toEqual({ checkoutId: "chk-1", authKey: "auth-abc", customerKey: "cust-1" });
    }
  });

  it("결제 실패(payment_failed)면 서버 문구 모달 → '결제 다시 시도'는 구독 신청으로", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    vi.mocked(billing.confirmCheckout).mockResolvedValue({
      outcome: "payment_failed",
      failure: { code: "REJECT_CARD_COMPANY", message: "카드사에서 결제를 거절했어요." },
    });

    const router = renderApp([SUCCESS_URL]);
    const dialog = await screen.findByRole("alertdialog", { name: "결제가 완료되지 않았어요" });
    expect(dialog).toHaveTextContent("카드사에서 결제를 거절했어요.");
    // 7C도 7A와 같은 구독 결제 배경(inert) 위.
    expect(screen.getByRole("heading", { level: 1, name: "구독 결제" }).closest("main")).toHaveAttribute("inert");
    expect(screen.queryByRole("dialog", { name: "결제를 확인하고 있어요" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "결제 다시 시도" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/billing/subscribe"));
  });

  it("미인증으로 success URL에 오면 로그인 후 같은 URL(쿼리 포함)로 돌아와 confirm한다(F7)", async () => {
    startWith(null);
    const session = createFakeSession({ user_metadata: { nickname: "새싹", grade: "H1" } });
    vi.mocked(supabase.auth.signInWithPassword).mockImplementation(() => {
      emitAuthChange("SIGNED_IN", session);
      return Promise.resolve({ data: { user: session.user, session }, error: null } as Awaited<
        ReturnType<typeof supabase.auth.signInWithPassword>
      >);
    });
    vi.mocked(billing.confirmCheckout).mockResolvedValue({
      outcome: "succeeded",
      subscription: { currentPeriodEnd: "x", nextBillingDate: "2027-01-29" },
    });

    const router = renderApp([SUCCESS_URL]);
    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    expect(router.state.location.state).toEqual({ returnTo: SUCCESS_URL });
    expect(billing.confirmCheckout).not.toHaveBeenCalled();

    fireEvent.change(await screen.findByLabelText("이메일"), { target: { value: "student@example.com" } });
    fireEvent.change(screen.getByLabelText("비밀번호"), { target: { value: "pw" } });
    fireEvent.click(screen.getByRole("button", { name: "이메일로 계속하기" }));
    fireEvent.click(await screen.findByRole("button", { name: "계속하기" }));

    await waitFor(() =>
      expect(`${router.state.location.pathname}${router.state.location.search}`).toBe(SUCCESS_URL),
    );
    expect(
      await screen.findByRole("dialog", { name: "Basic 구독이 시작되었어요" }),
    ).toBeInTheDocument();
    expect(billing.confirmCheckout).toHaveBeenCalledTimes(1);
  });

  it("/billing/이 아닌 보호 경로는 기존처럼 로그인 후 학년 기준 목적지로 간다", async () => {
    startWith(null);
    const session = createFakeSession({ user_metadata: { nickname: "새싹", grade: "H1" } });
    vi.mocked(supabase.auth.signInWithPassword).mockImplementation(() => {
      emitAuthChange("SIGNED_IN", session);
      return Promise.resolve({ data: { user: session.user, session }, error: null } as Awaited<
        ReturnType<typeof supabase.auth.signInWithPassword>
      >);
    });

    const router = renderApp(["/settings"]);
    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    expect(router.state.location.state).toBeNull();
    fireEvent.change(await screen.findByLabelText("이메일"), { target: { value: "student@example.com" } });
    fireEvent.change(screen.getByLabelText("비밀번호"), { target: { value: "pw" } });
    fireEvent.click(screen.getByRole("button", { name: "이메일로 계속하기" }));
    fireEvent.click(await screen.findByRole("button", { name: "계속하기" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/solve/pencilcanvas"));
  });

  describe("보호자 화면(ViewportGuard 밖, 휴대폰)", () => {
    const originalWidth = window.screen.width;
    const originalHeight = window.screen.height;

    beforeEach(() => {
      setScreen(390, 844);
      startWith(null);
    });

    afterEach(() => {
      setScreen(originalWidth, originalHeight);
    });

    it("휴대폰에서도 /guardian-consent/:token은 안내 오버레이 없이 렌더하고, 이름 확인 후 동의한다", async () => {
      vi.mocked(guardianApi.fetchGuardianConsentView).mockResolvedValue(GUARDIAN_VIEW);
      vi.mocked(guardianApi.decideGuardianConsent).mockResolvedValue({
        state: "approved",
        revokeAvailable: true,
        decidedAt: "2026-12-30T01:20:00.000Z",
      });

      renderApp(["/guardian-consent/tok-123"]);

      expect(
        await screen.findByRole("heading", { level: 1, name: "수풀잉 Basic 결제 동의 요청" }),
      ).toBeInTheDocument();
      expect(screen.queryByTestId("viewport-guard-overlay")).not.toBeInTheDocument();
      expect(guardianApi.fetchGuardianConsentView).toHaveBeenCalledWith("tok-123");
      expect(screen.getByText("월 27,000원")).toBeInTheDocument();
      // 페이지 h1은 결제 조건 카드 하나, 동의 카드는 h2 "미성년자 계약 안내" + 서버 문구.
      expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
      expect(
        screen.getByRole("heading", { level: 2, name: "미성년자 계약 안내" }),
      ).toBeInTheDocument();
      expect(screen.getAllByText(GUARDIAN_VIEW.minorContractNotice)).toHaveLength(1);
      expect(screen.queryByText("약관 버전")).not.toBeInTheDocument();

      const approve = screen.getByRole("button", { name: "동의합니다" });
      expect(approve).toBeDisabled();
      fireEvent.change(screen.getByLabelText("보호자 이름 확인"), { target: { value: "김민수" } });
      fireEvent.click(approve);

      expect(
        await screen.findByRole("heading", { level: 1, name: "동의가 완료되었어요" }),
      ).toBeInTheDocument();
      expect(guardianApi.decideGuardianConsent).toHaveBeenCalledWith("tok-123", {
        decision: "approve",
        guardianNameConfirm: "김민수",
      });
    });

    it("보호자 이름이 다르면 서버 문구 + 남은 횟수, 5회째 만료(410)면 만료 화면", async () => {
      const { ApiError } = await import("../shared/api/ApiError");
      vi.mocked(guardianApi.fetchGuardianConsentView).mockResolvedValue(GUARDIAN_VIEW);
      vi.mocked(guardianApi.decideGuardianConsent)
        .mockRejectedValueOnce(
          new ApiError(
            "validation_error",
            "보호자 이름이 요청한 정보와 달라요. 다시 확인해 주세요.",
            400,
            { remainingAttempts: 4 },
          ),
        )
        .mockRejectedValueOnce(new ApiError("guardian_token_expired", "링크가 만료됐어요.", 410));

      renderApp(["/guardian-consent/tok-9"]);
      fireEvent.change(await screen.findByLabelText("보호자 이름 확인"), {
        target: { value: "다른이름" },
      });
      fireEvent.click(screen.getByRole("button", { name: "동의합니다" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "보호자 이름이 요청한 정보와 달라요. 다시 확인해 주세요. (남은 횟수 4번)",
      );

      fireEvent.click(screen.getByRole("button", { name: "동의하지 않습니다" }));
      expect(
        await screen.findByRole("heading", { level: 1, name: "링크가 만료됐어요" }),
      ).toBeInTheDocument();
    });

    it("같은 휴대폰에서 앱 화면(/login)은 기존처럼 안내 오버레이를 띄운다", async () => {
      renderApp(["/login"]);
      expect(await screen.findByTestId("viewport-guard-overlay")).toBeInTheDocument();
    });

    it("철회 링크: 확인 모달(초점은 취소) → 철회하기 → 철회 완료", async () => {
      vi.mocked(guardianApi.revokeGuardianConsent).mockResolvedValue({
        state: "revoked",
        provider: "toss",
        usableUntil: "2027-01-29T15:00:00.000Z",
        revokedAt: "2026-12-30T01:30:00.000Z",
      });

      renderApp(["/guardian-consent/revoke/rv-1"]);
      expect(screen.queryByTestId("viewport-guard-overlay")).not.toBeInTheDocument();

      fireEvent.click(await screen.findByRole("button", { name: "동의 철회하기" }));
      expect(
        await screen.findByRole("alertdialog", { name: "동의를 철회할까요?" }),
      ).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "취소" })).toHaveFocus();
      expect(guardianApi.revokeGuardianConsent).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole("button", { name: "철회하기" }));
      expect(
        await screen.findByRole("heading", { level: 1, name: "동의를 철회했어요" }),
      ).toBeInTheDocument();
      expect(guardianApi.revokeGuardianConsent).toHaveBeenCalledTimes(1);
      expect(guardianApi.revokeGuardianConsent).toHaveBeenCalledWith("rv-1");
    });
  });

  describe("Stage QA MEDIUM-3 보강", () => {
    const RETRY_PREVIEW: CheckoutPreviewOpen = {
      ...OPEN_PREVIEW,
      retry: {
        available: true,
        card: { company: "신한", numberMasked: "****123*" },
        lastFailureMessage: "카드 한도가 부족해요.",
        consentRequired: false,
      },
    };

    beforeEach(() => {
      startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
      vi.mocked(billing.retryCheckout).mockReset();
      vi.mocked(billing.fetchGuardianConsentCurrent).mockReset();
    });

    async function openRetry() {
      vi.mocked(billing.fetchCheckoutPreview).mockResolvedValue(RETRY_PREVIEW);
      renderApp(["/billing/subscribe"]);
      expect(
        await screen.findByRole("heading", { level: 3, name: "결제를 다시 시도해 주세요" }),
      ).toBeInTheDocument();
      expect(
        within(screen.getByRole("region", { name: "결제를 다시 시도해 주세요" })).getByText("신한 ****123*"),
      ).toBeInTheDocument();
    }

    it("재결제 화면 왼쪽 현재 플랜 카드는 등록 카드·다음 결제일을 재결제 카드와 같은 미리보기 값으로(checkout은 '없음')", async () => {
      await openRetry();
      const plan = screen.getByRole("heading", { level: 3, name: "현재 플랜" }).closest("section");
      if (!plan) throw new Error("현재 플랜 카드 없음");
      const rows = within(plan)
        .getAllByRole("term")
        .map((term) => [term.textContent ?? "", term.nextElementSibling?.textContent ?? ""]);
      expect(rows).toContainEqual(["등록 카드", "신한 ****123*"]);
      expect(rows).toContainEqual(["다음 결제일", "2027년 1월 29일"]);
    });

    it("재결제 화면은 checkout과 같은 틀: h1 '구독 결제' > h2 '구독 관리' > [현재 플랜 h3, 재결제 카드 h3] 같은 2열(DOM 순서)", async () => {
      await openRetry();
      expect(screen.getAllByRole("heading", { level: 1 }).map((heading) => heading.textContent)).toEqual(["구독 결제"]);
      expect(screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual(["구독 관리"]);
      expect(screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent)).toEqual([
        "현재 플랜",
        "결제를 다시 시도해 주세요",
      ]);
      const retryCard = screen.getByRole("region", { name: "결제를 다시 시도해 주세요" });
      const plan = screen.getByRole("heading", { level: 3, name: "현재 플랜" }).closest("section");
      const grid = retryCard.parentElement;
      expect(plan?.parentElement).toBe(grid);
      expect(grid).toHaveClass("grid", "grid-cols-1", "lg:grid-cols-[minmax(0,424fr)_minmax(0,600fr)]");
      expect(Array.from(grid?.children ?? [])).toEqual([plan, retryCard]);
      expect(retryCard).toHaveClass("max-w-[600px]");
      // 섹션 제목은 2열 바로 앞, checkout과 같은 폭 묶음(600 → lg 1040).
      const section = screen.getByRole("region", { name: "구독 관리" });
      expect(grid?.previousElementSibling).toBe(screen.getByRole("heading", { level: 2, name: "구독 관리" }));
      expect(grid?.parentElement).toBe(section);
      expect(section).toHaveClass("max-w-[600px]", "lg:max-w-[1040px]", "gap-3");
    });

    it("재결제 성공: 동의 재사용({}) → 성공 모달", async () => {
      vi.mocked(billing.retryCheckout).mockResolvedValue({
        outcome: "succeeded",
        subscription: { currentPeriodEnd: "x", nextBillingDate: "2027-01-29" },
      });
      await openRetry();
      expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "결제 다시 시도" }));
      expect(
        await screen.findByRole("dialog", { name: "Basic 구독이 시작되었어요" }),
      ).toBeInTheDocument();
      expect(billing.retryCheckout).toHaveBeenCalledTimes(1);
      expect(billing.retryCheckout).toHaveBeenCalledWith({});
    });

    it("재결제 payment_failed: 서버 문구 모달 → '결제 다시 시도'로 닫고 미리보기 다시 조회", async () => {
      vi.mocked(billing.retryCheckout).mockResolvedValue({
        outcome: "payment_failed",
        failure: { code: "REJECT", message: "카드사에서 결제를 거절했어요." },
      });
      await openRetry();
      const previewCalls = vi.mocked(billing.fetchCheckoutPreview).mock.calls.length;
      fireEvent.click(screen.getByRole("button", { name: "결제 다시 시도" }));
      const dialog = await screen.findByRole("alertdialog", { name: "결제가 완료되지 않았어요" });
      expect(dialog).toHaveTextContent("카드사에서 결제를 거절했어요.");
      fireEvent.click(within(dialog).getByRole("button", { name: "결제 다시 시도" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
      await waitFor(() =>
        expect(vi.mocked(billing.fetchCheckoutPreview).mock.calls.length).toBe(previewCalls + 1),
      );
    });

    it("재결제 processing: 같은 본문으로 3초 뒤 다시 보내고 끝나면 결과", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.mocked(billing.retryCheckout)
        .mockResolvedValueOnce({ outcome: "processing" })
        .mockResolvedValueOnce({
          outcome: "succeeded",
          subscription: { currentPeriodEnd: "x", nextBillingDate: "2027-01-29" },
        });
      await openRetry();
      fireEvent.click(screen.getByRole("button", { name: "결제 다시 시도" }));
      expect(await screen.findByRole("button", { name: "결제를 확인하고 있어요" })).toBeDisabled();
      // Q-19(오너 확정 2026-12-09): 재결제 처리 중에도 같은 7A 팝업(재결제 화면 위, 배경 inert, 비활성 "결제 다시 시도").
      const processing = screen.getByRole("dialog", { name: "결제를 확인하고 있어요" });
      expect(within(processing).getByRole("button", { name: "결제 다시 시도" })).toBeDisabled();
      expect(within(processing).getByRole("status")).toHaveTextContent("화면을 닫지 말고 잠시만 기다려 주세요.");
      expect(screen.getAllByRole("status")).toHaveLength(1);
      expect(screen.getByRole("heading", { level: 1, name: "구독 결제" }).closest("main")).toHaveAttribute("inert");
      expect(screen.getByRole("banner")).toHaveAttribute("inert");
      await waitFor(() => expect(billing.retryCheckout).toHaveBeenCalledTimes(1));
      await act(() => vi.advanceTimersByTimeAsync(3_000));
      expect(
        await screen.findByRole("dialog", { name: "Basic 구독이 시작되었어요" }),
      ).toBeInTheDocument();
      expect(screen.queryByRole("dialog", { name: "결제를 확인하고 있어요" })).not.toBeInTheDocument();
      expect(billing.retryCheckout).toHaveBeenCalledTimes(2);
      expect(vi.mocked(billing.retryCheckout).mock.calls).toEqual([[{}], [{}]]);
    });

    it("재결제 400 consentRequired: 동의 두 개를 받아야 버튼이 켜지고, 동의 값을 담아 다시 보낸다", async () => {
      const { ApiError } = await import("../shared/api/ApiError");
      vi.mocked(billing.retryCheckout)
        .mockRejectedValueOnce(
          new ApiError("validation_error", "결제 조건에 다시 동의해 주세요.", 400, {
            consentRequired: true,
          }),
        )
        .mockResolvedValueOnce({
          outcome: "succeeded",
          subscription: { currentPeriodEnd: "x", nextBillingDate: "2027-01-29" },
        });
      await openRetry();
      fireEvent.click(screen.getByRole("button", { name: "결제 다시 시도" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("결제 조건에 다시 동의해 주세요.");
      const button = screen.getByRole("button", { name: "결제 다시 시도" });
      expect(button).toBeDisabled();
      fireEvent.click(
        screen.getByRole("checkbox", { name: "(필수) 정기결제(자동결제)에 동의합니다" }),
      );
      fireEvent.click(
        screen.getByRole("checkbox", { name: "(필수) 이용약관·환불정책에 동의합니다 (v1.2)" }),
      );
      expect(button).toBeEnabled();
      fireEvent.click(button);
      expect(
        await screen.findByRole("dialog", { name: "Basic 구독이 시작되었어요" }),
      ).toBeInTheDocument();
      expect(vi.mocked(billing.retryCheckout).mock.calls[1]).toEqual([
        { agreeRecurring: true, agreeTermsRefund: true },
      ]);
    });

    async function openCheckoutAndAgree() {
      vi.mocked(billing.fetchCheckoutPreview).mockResolvedValue(OPEN_PREVIEW);
      renderApp(["/billing/subscribe"]);
      await screen.findByRole("heading", { level: 3, name: "Basic 구독 신청" });
      fireEvent.click(
        screen.getByRole("checkbox", { name: "(필수) 정기결제(자동결제)에 동의합니다" }),
      );
      fireEvent.click(
        screen.getByRole("checkbox", { name: "(필수) 이용약관·환불정책에 동의합니다 (v1.2)" }),
      );
      return screen.getByRole("button", { name: "동의하고 카드 등록·결제하기" });
    }

    const START_RESPONSE = {
      checkoutId: "chk-1",
      customerKey: "cust-1",
      clientKey: "test_ck_x",
      successUrl: "https://app.test/billing/checkout/success?checkoutId=chk-1",
      failUrl: "https://app.test/billing/checkout/fail?checkoutId=chk-1",
    };

    it("결제 버튼 연타: start 1회·카드 등록창 1회(즉시 비활성 + ref 가드)", async () => {
      let resolveStart: (value: typeof START_RESPONSE) => void = () => {};
      vi.mocked(billing.startCheckout).mockReturnValue(
        new Promise((resolve) => (resolveStart = resolve)),
      );
      const pay = await openCheckoutAndAgree();
      fireEvent.click(pay);
      fireEvent.click(pay);
      fireEvent.click(pay);
      expect(pay).toBeDisabled();
      await act(() => {
        resolveStart(START_RESPONSE);
        return Promise.resolve();
      });
      await waitFor(() => expect(requestBillingAuth).toHaveBeenCalledTimes(1));
      expect(billing.startCheckout).toHaveBeenCalledTimes(1);
    });

    it("SDK 로드 실패 → '카드 등록창 열기' 노출 → 누르면 start 없이 SDK만 다시 열기", async () => {
      vi.mocked(billing.startCheckout).mockResolvedValue(START_RESPONSE);
      vi.mocked(loadTossPayments).mockRejectedValueOnce(new Error("script error"));
      const pay = await openCheckoutAndAgree();
      fireEvent.click(pay);
      const reopen = await screen.findByRole("button", { name: "카드 등록창 열기" });
      expect(screen.getByRole("alert")).toHaveTextContent("카드 등록창을 열지 못했어요.");
      expect(requestBillingAuth).not.toHaveBeenCalled();
      fireEvent.click(reopen);
      await waitFor(() => expect(requestBillingAuth).toHaveBeenCalledTimes(1));
      expect(billing.startCheckout).toHaveBeenCalledTimes(1);
      expect(loadTossPayments).toHaveBeenCalledTimes(2);
    });

    it("SDK 열기(requestBillingAuth) 실패도 같은 재시도 버튼", async () => {
      vi.mocked(billing.startCheckout).mockResolvedValue(START_RESPONSE);
      requestBillingAuth.mockRejectedValueOnce(new Error("open failed"));
      const pay = await openCheckoutAndAgree();
      fireEvent.click(pay);
      fireEvent.click(await screen.findByRole("button", { name: "카드 등록창 열기" }));
      await waitFor(() => expect(requestBillingAuth).toHaveBeenCalledTimes(2));
      expect(billing.startCheckout).toHaveBeenCalledTimes(1);
    });

    it("결제 복귀 네트워크 실패 → '다시 확인'으로 같은 authKey 재확인 → 성공", async () => {
      const { NetworkError } = await import("../shared/api/NetworkError");
      vi.mocked(billing.confirmCheckout)
        .mockRejectedValueOnce(new NetworkError("unreachable"))
        .mockResolvedValueOnce({
          outcome: "succeeded",
          subscription: { currentPeriodEnd: "x", nextBillingDate: "2027-01-29" },
        });
      renderApp([SUCCESS_URL]);
      const dialog = await screen.findByRole("alertdialog", {
        name: "결제 결과를 확인하지 못했어요",
      });
      fireEvent.click(within(dialog).getByRole("button", { name: "다시 확인" }));
      expect(
        await screen.findByRole("dialog", { name: "Basic 구독이 시작되었어요" }),
      ).toBeInTheDocument();
      expect(vi.mocked(billing.confirmCheckout).mock.calls).toEqual([
        [{ checkoutId: "chk-1", authKey: "auth-abc", customerKey: "cust-1" }],
        [{ checkoutId: "chk-1", authKey: "auth-abc", customerKey: "cust-1" }],
      ]);
    });

    function guardianPendingThenApproved() {
      let approved = false;
      vi.mocked(billing.fetchCheckoutPreview).mockImplementation(() =>
        Promise.resolve<CheckoutPreviewResponse>(
          approved
            ? OPEN_PREVIEW
            : { ...OPEN_PREVIEW, ageDeclaration: "minor_under_19", blocker: "guardian_pending" },
        ),
      );
      vi.mocked(billing.fetchGuardianConsentCurrent).mockImplementation(() =>
        Promise.resolve(
          approved
            ? { status: "approved" as const, guardianNameMasked: "김*수" }
            : {
                status: "pending" as const,
                guardianNameMasked: "김*수",
                contactMasked: "g***@example.com",
              },
        ),
      );
      return () => {
        approved = true;
      };
    }

    it("보호자 대기: 30초 폴링에서 approved가 되면 구독 신청 화면으로", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const approve = guardianPendingThenApproved();
      renderApp(["/billing/subscribe"]);
      expect(
        await screen.findByRole("dialog", { name: "보호자 동의를 기다리고 있어요" }),
      ).toBeInTheDocument();
      await waitFor(() => expect(billing.fetchGuardianConsentCurrent).toHaveBeenCalledTimes(1));
      expect(await screen.findByText("g***@example.com")).toBeInTheDocument();

      approve();
      await act(() => vi.advanceTimersByTimeAsync(29_000));
      expect(billing.fetchGuardianConsentCurrent).toHaveBeenCalledTimes(1);
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(
        await screen.findByRole("heading", { level: 3, name: "Basic 구독 신청" }),
      ).toBeInTheDocument();
      expect(billing.fetchGuardianConsentCurrent).toHaveBeenCalledTimes(2);
    });

    it("보호자 대기: 탭이 다시 보이면(visibilitychange) 바로 조회해 approved면 구독 신청 화면으로", async () => {
      const approve = guardianPendingThenApproved();
      renderApp(["/billing/subscribe"]);
      await screen.findByRole("dialog", { name: "보호자 동의를 기다리고 있어요" });
      await waitFor(() => expect(billing.fetchGuardianConsentCurrent).toHaveBeenCalledTimes(1));

      approve();
      const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(
        await screen.findByRole("heading", { level: 3, name: "Basic 구독 신청" }),
      ).toBeInTheDocument();
      expect(billing.fetchGuardianConsentCurrent).toHaveBeenCalledTimes(2);
      visibility.mockRestore();
    });

    it("환불정책 보기 링크는 44px 히트 영역(줄 높이는 음수 여백으로 유지)", async () => {
      vi.mocked(billing.fetchCheckoutPreview).mockResolvedValue(OPEN_PREVIEW);
      renderApp(["/billing/subscribe"]);
      const link = await screen.findByRole("link", { name: /^환불정책 보기/ });
      expect(link).toHaveClass("inline-flex", "min-h-11", "items-center", "-my-3");
      expect(link).toHaveAccessibleName("환불정책 보기 (새 탭)");
      expect(link).toHaveAttribute("href", "https://example.test/refund");
    });
  });
});

describe("설정 화면 Figma 정합(BILL-10A~10E, `/settings`)", () => {
  function sectionOf(title: string): HTMLElement {
    const section = screen.getByRole("heading", { level: 2, name: title }).closest("section");
    if (!section) throw new Error(`섹션 없음: ${title}`);
    return section;
  }

  it("헤더 한 행·Title 1 가운데 h1 하나, 10B(결제 열림): 이용 종료 상자 + 구독 신청 + 결제 내역·카드 변경 '없음' 정적 행", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    renderApp(["/settings"]);

    const title = await screen.findByRole("heading", { level: 1, name: "설정" });
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(title).toHaveClass("text-[28px]", "leading-[34px]", "font-bold");
    expect(title.parentElement).toHaveClass("text-center");
    const banner = screen.getByRole("banner");
    expect(within(banner).getByRole("link", { name: "마이페이지" })).toHaveAttribute("href", "/mypage");
    expect(within(banner).getByRole("img", { name: "수풀잉 로고" })).toBeInTheDocument();
    expect(within(banner).queryByRole("button")).not.toBeInTheDocument();

    // 구독·결제 카드는 이용 상태 조회 뒤에 그려진다 — 행이 나타날 때까지 기다린 다음 카드를 찾는다.
    const subscribe = await screen.findByRole("link", { name: "구독 신청 Basic 월 27,000원" });
    expect(subscribe).toHaveAttribute("href", "/billing/subscribe");
    const billingCard = sectionOf("구독·결제");
    expect(billingCard).toContainElement(subscribe);
    expect(within(billingCard).getByText("이용 종료").parentElement).toHaveAttribute("data-tone", "ended");
    expect(within(billingCard).getByText("이용 종료").parentElement).toHaveClass("bg-plan-summary-ended");

    // 이력이 없어도 Figma대로 값 "없음" 행을 보이되, 이동 대상 근거가 없어 누를 수 없다.
    const payments = await within(billingCard).findByText("결제 내역·청구서");
    const paymentsRow = payments.parentElement;
    expect(paymentsRow?.tagName).toBe("DIV");
    expect(paymentsRow).toHaveTextContent("결제 내역·청구서 없음");
    expect(paymentsRow?.querySelector("[data-chevron]")).toBeNull();
    const cardRow = within(billingCard).getByText("결제 카드 변경").parentElement;
    expect(cardRow?.tagName).toBe("DIV");
    expect(cardRow).toHaveTextContent("결제 카드 변경 없음");
    expect(within(billingCard).queryByRole("link", { name: /결제 내역/ })).not.toBeInTheDocument();
    expect(within(billingCard).queryByRole("button", { name: /결제 카드 변경/ })).not.toBeInTheDocument();
    // 카드의 마지막 행이 실제 마지막 자식(구분선 없음 클래스가 적용되는 자리).
    expect(cardRow?.parentElement?.lastElementChild).toBe(cardRow);
    expect(cardRow).toHaveClass("last:border-b-0");
  });

  it("10A 오픈 무료(결제 닫힘): 무료 상자 + '구독 신청 및 관리 · 오픈 무료 이용 중' 정보 행(이동 없음)", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    vi.mocked(fetchBillingStatus).mockResolvedValue(
      statusOf({
        entitlement: "open_promo",
        canUseAi: true,
        notice: { kind: "open_promo", message: "12월 29일까지 무료로 이용할 수 있어요." },
        checkoutAvailable: false,
      }),
    );
    renderApp(["/settings"]);

    const billingCard = await waitFor(() => sectionOf("구독·결제"));
    expect(within(billingCard).getByText("오픈 무료").parentElement).toHaveAttribute("data-tone", "free");
    const entry = await within(billingCard).findByText("구독 신청 및 관리");
    expect(entry.parentElement?.tagName).toBe("DIV");
    expect(entry.parentElement).toHaveTextContent("구독 신청 및 관리 오픈 무료 이용 중");
    expect(within(billingCard).queryByRole("link")).not.toBeInTheDocument();
    expect(await within(billingCard).findByText("결제 내역·청구서")).toBeInTheDocument();
    expect(within(billingCard).getByText("결제 카드 변경").parentElement).toHaveTextContent("없음");
    expect(billing.fetchCheckoutPreview).not.toHaveBeenCalled();
  });

  it("10A 무료 체험(결제 열림): '구독 신청 및 관리 · 무료 체험 이용 중' → 구독 신청", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    vi.mocked(fetchBillingStatus).mockResolvedValue(
      statusOf({
        entitlement: "trial",
        canUseAi: true,
        notice: { kind: "trial", message: "무료 체험이 3일 남았어요." },
        checkoutAvailable: true,
      }),
    );
    const router = renderApp(["/settings"]);
    fireEvent.click(await screen.findByRole("link", { name: "구독 신청 및 관리 무료 체험 이용 중" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/billing/subscribe"));
  });

  it("DOM 순서 구독·결제 → 계정 → 보호자 동의, 계정·보호자 동의는 같은 2열 행(lg 이상 나란히)", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    vi.mocked(billing.fetchCheckoutPreview).mockResolvedValue({
      ...OPEN_PREVIEW,
      ageDeclaration: "minor_under_19",
      blocker: "guardian_consent_required",
    });
    vi.mocked(billing.fetchGuardianConsentCurrent).mockResolvedValue({ status: "pending", guardianNameMasked: "김*수" });
    renderApp(["/settings"]);

    expect(await screen.findByText("보호자 동의 상태")).toBeInTheDocument();
    const titles = screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent);
    expect(titles).toEqual(["구독·결제", "계정", "보호자 동의 (만 19세 미만)"]);

    const account = sectionOf("계정");
    const guardian = sectionOf("보호자 동의 (만 19세 미만)");
    const row = account.parentElement;
    expect(guardian.parentElement).toBe(row);
    expect(Array.from(row?.children ?? [])).toEqual([account, guardian]);
    expect(row).toHaveClass("grid", "grid-cols-1", "lg:grid-cols-2");
    // 구독·결제 카드는 2열 행 밖(전체 폭).
    expect(row?.contains(sectionOf("구독·결제"))).toBe(false);
    // 보호자 동의 상태 행은 이동 대상이 정해지지 않아 정적 행(Q-4).
    expect(within(guardian).queryByRole("link")).not.toBeInTheDocument();
    expect(within(account).getByRole("button", { name: "로그아웃" })).toBeInTheDocument();
  });

  it("만 19세 미만이 아니면 보호자 동의 섹션 없이 계정만 2열 행 왼쪽 칸", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    renderApp(["/settings"]);
    await screen.findByRole("link", { name: "구독 신청 Basic 월 27,000원" });
    expect(screen.queryByRole("heading", { level: 2, name: /보호자 동의/ })).not.toBeInTheDocument();
    const account = sectionOf("계정");
    expect(account.parentElement?.children).toHaveLength(1);
    expect(account.parentElement).toHaveClass("lg:grid-cols-2");
  });
});

describe("구독 결제 Figma 정합(BILL-3A `504:968` / 3B `504:1562`, `/billing/subscribe` checkout)", () => {
  const BUTTONS_HINT = "구독을 시작한 뒤에 카드 변경과 구독 해지를 할 수 있어요.";

  function planCard(): HTMLElement {
    const section = screen.getByRole("heading", { level: 3, name: "현재 플랜" }).closest("section");
    if (!section) throw new Error("현재 플랜 카드 없음");
    return section;
  }

  /** 현재 플랜 카드 InfoRows(`<dt>`/`<dd>`) → [이름, 값] 목록. */
  function planRows(): [string, string][] {
    return within(planCard())
      .getAllByRole("term")
      .map((term) => [term.textContent ?? "", term.nextElementSibling?.textContent ?? ""]);
  }

  function expectBackHeaderWithoutTabs() {
    const banner = screen.getByRole("banner");
    expect(within(banner).getByRole("link", { name: "설정" })).toHaveAttribute("href", "/settings");
    expect(within(banner).getByRole("img", { name: "수풀잉 로고" })).toBeInTheDocument();
    expect(within(banner).queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "마이페이지" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "문제풀기" })).not.toBeInTheDocument();
  }

  it("헤더 로고 + '‹ 설정'(탭 없음), Title 1 '구독 결제' 가운데 h1 하나 → h2 '구독 관리' → [현재 플랜 h3, Basic 구독 신청 h3] 2열(DOM 순서)", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    renderApp(["/billing/subscribe"]);

    const title = await screen.findByRole("heading", { level: 1, name: "구독 결제" });
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(title).toHaveClass("text-[28px]", "leading-[34px]", "font-bold");
    expect(title.parentElement).toHaveClass("text-center");
    expectBackHeaderWithoutTabs();

    // 헤딩 개요: h1 구독 결제 > h2 구독 관리 > h3 현재 플랜 · h3 Basic 구독 신청(두 카드는 "구독 관리"의 형제 하위, 8A와 같은 단계).
    expect(screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual(["구독 관리"]);
    expect(screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent)).toEqual([
      "현재 플랜",
      "Basic 구독 신청",
    ]);
    const checkoutCard = screen.getByRole("region", { name: "Basic 구독 신청" });
    const plan = planCard();
    // 두 카드는 같은 2열 grid의 자식이고, 왼쪽(현재 플랜)이 DOM에서 먼저(lg 미만 1열 읽기 순서).
    const grid = plan.parentElement;
    expect(grid).toBe(checkoutCard.parentElement);
    expect(grid).toHaveClass("grid", "grid-cols-1", "lg:grid-cols-[minmax(0,424fr)_minmax(0,600fr)]");
    expect(Array.from(grid?.children ?? [])).toEqual([plan, checkoutCard]);
    // 섹션 제목 "구독 관리"는 카드 묶음 바로 앞, 같은 폭 묶음 안.
    expect(grid?.previousElementSibling).toBe(screen.getByRole("heading", { level: 2, name: "구독 관리" }));
    expect(grid?.parentElement).toHaveClass("max-w-[600px]", "lg:max-w-[1040px]");
  });

  it("현재 플랜 4행(무료 체험·없음·없음·필요 없음) + '카드 변경'·'구독 해지'는 보이지만 비활성이고 이유가 설명으로 연결된다", async () => {
    vi.mocked(fetchBillingStatus).mockResolvedValue(
      statusOf({ entitlement: "trial", canUseAi: true, notice: null, checkoutAvailable: true }),
    );
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    renderApp(["/billing/subscribe"]);

    await screen.findByRole("heading", { level: 1, name: "구독 결제" });
    await waitFor(() =>
      expect(planRows()).toEqual([
        ["현재 플랜", "무료 체험"],
        ["다음 결제일", "없음"],
        ["등록 카드", "없음"],
        ["보호자 동의", "필요 없음"],
      ]),
    );
    expect(billing.fetchGuardianConsentCurrent).not.toHaveBeenCalled();

    const buttons = within(planCard()).getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual(["카드 변경", "구독 해지"]);
    for (const button of buttons) {
      expect(button).toBeDisabled();
      expect(button).toHaveAccessibleDescription(BUTTONS_HINT);
    }
    // 구독 신청 카드 결제 버튼은 기존대로 동의 전 비활성 + 동의 안내(현재 플랜 카드 문구와 섞이지 않는다).
    expect(screen.getByRole("button", { name: "동의하고 카드 등록·결제하기" })).not.toHaveAccessibleDescription(
      BUTTONS_HINT,
    );
  });

  it("이용 종료(expired) 사용자는 현재 플랜 '이용 종료'", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    renderApp(["/billing/subscribe"]);
    await screen.findByRole("heading", { level: 1, name: "구독 결제" });
    await waitFor(() => expect(planRows()[0]).toEqual(["현재 플랜", "이용 종료"]));
  });

  it("만 19세 미만은 보호자 동의 행에 현재 동의 상태(완료 · 이름 · 동의일)", async () => {
    vi.mocked(fetchBillingStatus).mockResolvedValue(
      statusOf({ entitlement: "open_promo", canUseAi: true, notice: null, checkoutAvailable: true }),
    );
    vi.mocked(billing.fetchCheckoutPreview).mockResolvedValue({
      ...OPEN_PREVIEW,
      ageDeclaration: "minor_under_19",
    });
    vi.mocked(billing.fetchGuardianConsentCurrent).mockResolvedValue({
      status: "approved",
      guardianNameMasked: "김*수",
      decidedAt: "2026-12-01T03:00:00.000Z",
    });
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    renderApp(["/billing/subscribe"]);

    await screen.findByRole("heading", { level: 1, name: "구독 결제" });
    await waitFor(() =>
      expect(planRows()).toEqual([
        ["현재 플랜", "오픈 무료"],
        ["다음 결제일", "없음"],
        ["등록 카드", "없음"],
        ["보호자 동의", "완료 · 김*수 · 12월 1일"],
      ]),
    );
  });

  it("연령 단계도 같은 '‹ 설정' 헤더, 카드 제목이 유일한 h1이고 현재 플랜 카드는 없다", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    vi.mocked(billing.fetchCheckoutPreview).mockResolvedValue({
      ...OPEN_PREVIEW,
      blocker: "age_declaration_required",
      ageDeclaration: null,
    });
    renderApp(["/billing/subscribe"]);
    await screen.findByRole("heading", { level: 1, name: "구독을 시작하기 전에 나이를 확인할게요" });
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expectBackHeaderWithoutTabs();
    expect(screen.queryByRole("heading", { name: "구독 결제" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "현재 플랜" })).not.toBeInTheDocument();
  });

  it("보호자 입력(5A): '‹ 설정' 헤더 + h1 '보호자 동의' > h2 '보호자 동의 요청'(폭 560) > 카드 h3, 카드는 연녹 토큰·입력칸 흰색", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    vi.mocked(billing.fetchCheckoutPreview).mockResolvedValue({
      ...OPEN_PREVIEW,
      blocker: "guardian_consent_required",
      ageDeclaration: "minor_under_19",
    });
    renderApp(["/billing/subscribe"]);
    const cardTitle = await screen.findByRole("heading", { level: 3, name: "보호자 동의를 요청해 주세요" });
    expect(screen.getAllByRole("heading", { level: 1 }).map((heading) => heading.textContent)).toEqual(["보호자 동의"]);
    expect(screen.getByRole("heading", { level: 1 })).toHaveClass("text-[28px]", "leading-[34px]", "font-bold");
    expect(screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual([
      "보호자 동의 요청",
    ]);
    expectBackHeaderWithoutTabs();
    expect(screen.queryByRole("heading", { name: "현재 플랜" })).not.toBeInTheDocument();

    const section = screen.getByRole("region", { name: "보호자 동의 요청" });
    expect(section).toHaveClass("w-full", "max-w-[560px]", "gap-3");
    const card = screen.getByRole("region", { name: "보호자 동의를 요청해 주세요" });
    expect(card.parentElement).toBe(section);
    expect(card).toContainElement(cardTitle);
    expect(card).toHaveClass("bg-fill-light-green");
    expect(card).not.toHaveClass("bg-bg-elevated");
    // 입력칸은 흰 표면(연녹 카드 위에서 구분된다).
    expect(screen.getByLabelText("보호자 이름").parentElement).toHaveClass("bg-bg-elevated");
    // 관계 선택은 흰 카드형(chip) 라디오, 터치 44px.
    const relation = screen.getByRole("radio", { name: "모" }).nextElementSibling;
    expect(relation).toHaveClass("bg-bg-elevated", "rounded-[8px]", "min-h-11");
  });
});

describe("보호자 동의 대기 팝업(BILL-5B `507:3128`, `/billing/subscribe` guardianWaiting)", () => {
  const PENDING_PREVIEW: CheckoutPreviewOpen = {
    ...OPEN_PREVIEW,
    ageDeclaration: "minor_under_19",
    blocker: "guardian_pending",
  };
  let CURRENT: GuardianConsentCurrentResponse;

  beforeEach(() => {
    CURRENT = {
      status: "pending",
      guardianNameMasked: "김*희",
      contactMasked: "g***@example.com",
      relation: "mother",
      // KST 12월 30일 10:12 / 1월 6일 10:12
      requestedAt: "2026-12-30T01:12:00.000Z",
      expiresAt: "2027-01-06T01:12:00.000Z",
      // 쿨다운 중 = 테스트 시각 + 60초. 먼 미래(2099)는 setTimeout 지연이 32비트를 넘어 즉시 실행된다(S3 QA).
      resendAvailableAt: new Date(Date.now() + 60_000).toISOString(),
    };
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    vi.mocked(billing.fetchGuardianConsentCurrent).mockReset();
    vi.mocked(billing.requestGuardianConsent).mockReset();
  });

  function rowsOf(container: HTMLElement): [string, string][] {
    return within(container)
      .getAllByRole("term")
      .map((term) => [term.textContent ?? "", term.nextElementSibling?.textContent ?? ""]);
  }

  it("5A 틀 위 팝업: 이름·X/Escape 없음·첫 포커스 '정보 수정'·배경(헤더 포함) inert·4행(관계·요청 일시)", async () => {
    vi.mocked(billing.fetchCheckoutPreview).mockResolvedValue(PENDING_PREVIEW);
    vi.mocked(billing.fetchGuardianConsentCurrent).mockResolvedValue(CURRENT);
    renderApp(["/billing/subscribe"]);

    const dialog = await screen.findByRole("dialog", { name: "보호자 동의를 기다리고 있어요" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(within(dialog).getByRole("heading", { level: 2, name: "보호자 동의를 기다리고 있어요" })).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "닫기" })).not.toBeInTheDocument();
    const edit = within(dialog).getByRole("button", { name: "정보 수정" });
    expect(edit).toHaveFocus();
    expect(edit).toHaveClass("bg-brand", "flex-1");

    await within(dialog).findByText("김*희 (모)");
    expect(rowsOf(dialog)).toEqual([
      ["보호자", "김*희 (모)"],
      ["보낸 곳", "g***@example.com"],
      ["요청 일시", "12월 30일 10:12"],
      ["링크 만료", "1월 6일 10:12"],
    ]);
    // 쿨다운 중이라 다시 보내기는 비활성(primary 비활성 모양), 포커스는 그대로 정보 수정.
    expect(within(dialog).getByRole("button", { name: "다시 보내기" })).toBeDisabled();
    expect(edit).toHaveFocus();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "보호자 동의를 기다리고 있어요" })).toBeInTheDocument();

    // 배경 = 5A 틀(h1 "보호자 동의" > h2 "보호자 동의 요청" > 빈 입력 카드), 위쪽 정렬, 헤더 "‹ 설정"까지 inert.
    const title = screen.getByRole("heading", { level: 1, name: "보호자 동의" });
    expect(screen.getByRole("heading", { level: 2, name: "보호자 동의 요청" })).toBeInTheDocument();
    const main = title.closest("main");
    expect(main).toHaveAttribute("inert");
    expect(main).not.toHaveClass("justify-center");
    expect(main?.contains(dialog)).toBe(false);
    const banner = screen.getByRole("banner");
    expect(banner).toHaveAttribute("inert");
    expect(within(banner).getByRole("link", { name: /설정/ })).toHaveAttribute("href", "/settings");
    expect(screen.getByLabelText("보호자 이름")).toHaveValue("");
    expect(screen.queryByRole("button", { name: "돌아가기" })).not.toBeInTheDocument();
  });

  it("서버가 관계·요청 일시를 안 주거나 잘못된 타입이면 그 부분만 생략", async () => {
    vi.mocked(billing.fetchCheckoutPreview).mockResolvedValue(PENDING_PREVIEW);
    vi.mocked(billing.fetchGuardianConsentCurrent).mockResolvedValue({
      ...CURRENT,
      relation: "uncle",
      requestedAt: 1_767_000_000_000,
    } as unknown as GuardianConsentCurrentResponse);
    renderApp(["/billing/subscribe"]);

    const dialog = await screen.findByRole("dialog", { name: "보호자 동의를 기다리고 있어요" });
    await within(dialog).findByText("김*희");
    expect(rowsOf(dialog)).toEqual([
      ["보호자", "김*희"],
      ["보낸 곳", "g***@example.com"],
      ["링크 만료", "1월 6일 10:12"],
    ]);
  });

  it("정보 수정 → 5A 폼(팝업 닫힘·inert 해제) → '돌아가기'로 다시 대기 팝업", async () => {
    vi.mocked(billing.fetchCheckoutPreview).mockResolvedValue(PENDING_PREVIEW);
    vi.mocked(billing.fetchGuardianConsentCurrent).mockResolvedValue(CURRENT);
    renderApp(["/billing/subscribe"]);

    const dialog = await screen.findByRole("dialog", { name: "보호자 동의를 기다리고 있어요" });
    fireEvent.click(within(dialog).getByRole("button", { name: "정보 수정" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const cardTitle = screen.getByRole("heading", { level: 3, name: "보호자 동의를 요청해 주세요" });
    expect(cardTitle.closest("main")).not.toHaveAttribute("inert");
    expect(screen.getByRole("banner")).not.toHaveAttribute("inert");
    expect(screen.getByRole("button", { name: "보호자에게 동의 요청 보내기" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "돌아가기" }));
    expect(await screen.findByRole("dialog", { name: "보호자 동의를 기다리고 있어요" })).toBeInTheDocument();
  });

  it("새로고침 뒤(보낸 요청 없음) 쿨다운이 지났으면 '다시 보내기'는 정보 입력으로", async () => {
    vi.mocked(billing.fetchCheckoutPreview).mockResolvedValue(PENDING_PREVIEW);
    vi.mocked(billing.fetchGuardianConsentCurrent).mockResolvedValue({
      ...CURRENT,
      resendAvailableAt: "2020-01-01T00:00:00.000Z",
    });
    renderApp(["/billing/subscribe"]);

    const dialog = await screen.findByRole("dialog", { name: "보호자 동의를 기다리고 있어요" });
    const resend = within(dialog).getByRole("button", { name: "다시 보내기" });
    await waitFor(() => expect(resend).toBeEnabled());
    fireEvent.click(resend);
    expect(await screen.findByRole("heading", { level: 3, name: "보호자 동의를 요청해 주세요" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(billing.requestGuardianConsent).not.toHaveBeenCalled();
  });

  it("5A에서 보내면 대기 팝업 → 60초 쿨다운 뒤 '다시 보내기'가 같은 요청을 다시 보내고 대기 정보를 다시 조회", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let sent = false;
    vi.mocked(billing.fetchCheckoutPreview).mockImplementation(() =>
      Promise.resolve<CheckoutPreviewResponse>(
        sent ? PENDING_PREVIEW : { ...PENDING_PREVIEW, blocker: "guardian_consent_required" },
      ),
    );
    const resendAt = new Date(Date.now() + 60_000).toISOString();
    vi.mocked(billing.fetchGuardianConsentCurrent).mockResolvedValue({ ...CURRENT, resendAvailableAt: resendAt });
    vi.mocked(billing.requestGuardianConsent).mockImplementation(() => {
      sent = true;
      return Promise.resolve({
        status: "pending",
        guardianNameMasked: "김*희",
        contactMasked: "g***@example.com",
        expiresAt: CURRENT.expiresAt ?? null,
        resendAvailableAt: resendAt,
        relation: "mother",
        requestedAt: CURRENT.requestedAt ?? null,
      });
    });
    renderApp(["/billing/subscribe"]);

    fireEvent.change(await screen.findByLabelText("보호자 이름"), { target: { value: "김민희" } });
    fireEvent.click(screen.getByRole("radio", { name: "모" }));
    fireEvent.change(screen.getByLabelText("보호자 이메일"), { target: { value: "guardian@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "보호자에게 동의 요청 보내기" }));

    const dialog = await screen.findByRole("dialog", { name: "보호자 동의를 기다리고 있어요" });
    await waitFor(() => expect(billing.fetchGuardianConsentCurrent).toHaveBeenCalledTimes(1));
    // 배경 폼은 새로 마운트된 빈 폼(보낸 값·전송 중 상태가 남지 않는다).
    expect(screen.getByLabelText("보호자 이름")).toHaveValue("");
    const resend = within(dialog).getByRole("button", { name: "다시 보내기" });
    expect(resend).toBeDisabled();

    await act(() => vi.advanceTimersByTimeAsync(60_000));
    await waitFor(() => expect(resend).toBeEnabled());
    const currentCalls = vi.mocked(billing.fetchGuardianConsentCurrent).mock.calls.length;
    fireEvent.click(resend);
    await waitFor(() => expect(billing.requestGuardianConsent).toHaveBeenCalledTimes(2));
    expect(vi.mocked(billing.requestGuardianConsent).mock.calls).toEqual([
      [{ guardianName: "김민희", relation: "mother", email: "guardian@example.com" }],
      [{ guardianName: "김민희", relation: "mother", email: "guardian@example.com" }],
    ]);
    await waitFor(() =>
      expect(vi.mocked(billing.fetchGuardianConsentCurrent).mock.calls.length).toBeGreaterThan(currentCalls),
    );
    expect(screen.getByRole("dialog", { name: "보호자 동의를 기다리고 있어요" })).toBeInTheDocument();
  });
});

describe("보호자 동의 페이지 Figma 정합 S4(BILL-6A~6D, `/guardian-consent/:token`)", () => {
  const originalWidth = window.screen.width;
  const originalHeight = window.screen.height;
  const REVOKE_TOKEN = "rvk_S4-secret-token-0123456789abcdefghijklmnopq";
  // KST 2026-12-30 10:20 / 10:30, 이용 가능 끝 KST 2027-01-30 00:00(= "1월 29일 자정").
  const DECIDED_AT = "2026-12-30T01:20:00.000Z";
  const REVOKED_AT = "2026-12-30T01:30:00.000Z";
  const USABLE_UNTIL = "2027-01-29T15:00:00.000Z";

  beforeEach(() => {
    setScreen(375, 812);
    startWith(null);
    vi.mocked(guardianApi.fetchGuardianConsentView).mockReset();
    vi.mocked(guardianApi.decideGuardianConsent).mockReset();
    vi.mocked(guardianApi.revokeGuardianConsent).mockReset();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    setScreen(originalWidth, originalHeight);
  });

  function rowsOf(container: HTMLElement): [string, string][] {
    return within(container)
      .getAllByRole("term")
      .map((term) => [term.textContent ?? "", term.nextElementSibling?.textContent ?? ""]);
  }

  function storageText(storage: Storage): string {
    const entries: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index) ?? "";
      entries.push(`${key}=${storage.getItem(key) ?? ""}`);
    }
    return entries.join("\n");
  }

  /** 보안 L-3: 철회 토큰은 메모리(React 상태)에만 — URL·history·라우터 state·storage·DOM·콘솔에 없다. */
  function expectTokenNowhere(router: ReturnType<typeof renderApp>, consoleCalls: unknown[][]) {
    expect(window.location.href).not.toContain(REVOKE_TOKEN);
    expect(JSON.stringify(window.history.state ?? null)).not.toContain(REVOKE_TOKEN);
    expect(JSON.stringify(router.state.location)).not.toContain(REVOKE_TOKEN);
    expect(storageText(window.localStorage)).not.toContain(REVOKE_TOKEN);
    expect(storageText(window.sessionStorage)).not.toContain(REVOKE_TOKEN);
    expect(document.documentElement.outerHTML).not.toContain(REVOKE_TOKEN);
    expect(JSON.stringify(consoleCalls)).not.toContain(REVOKE_TOKEN);
  }

  function spyConsole(): { calls: unknown[][]; restore: () => void } {
    const calls: unknown[][] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        calls.push(args);
      }),
    );
    return { calls, restore: () => spies.forEach((spy) => spy.mockRestore()) };
  }

  async function approve() {
    fireEvent.change(await screen.findByLabelText("보호자 이름 확인"), { target: { value: "김민수" } });
    fireEvent.click(screen.getByRole("button", { name: "동의합니다" }));
  }

  it("6A: 결제 조건 카드 아래 동의 카드(lg 이상도 세로 쌓기), InfoRow 8행 — 해지 방법·환불 기준은 줄바꿈 행, 환불정책 링크는 환불 기준 값 뒤", async () => {
    vi.mocked(guardianApi.fetchGuardianConsentView).mockResolvedValue({
      ...GUARDIAN_VIEW,
      refundPolicyUrl: "https://example.test/refund",
    });
    renderApp(["/guardian-consent/tok-6a"]);

    const terms = (
      await screen.findByRole("heading", { level: 1, name: "수풀잉 Basic 결제 동의 요청" })
    ).closest("section");
    const decision = screen.getByRole("heading", { level: 2, name: "미성년자 계약 안내" }).closest("section");
    if (!terms || !decision) throw new Error("카드 section 없음");
    const stack = terms.parentElement;
    expect(stack).toBe(decision.parentElement);
    expect(stack).toHaveClass("w-full", "max-w-[1040px]", "flex", "flex-col", "gap-4");
    expect(stack?.className).not.toMatch(/grid|lg:grid-cols-2/);
    // DOM 순서 = 결제 조건 → 동의.
    expect(terms.compareDocumentPosition(decision) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 6A(약관 + 동의 폼)는 위쪽 정렬 유지(오너 확정 2026-12-09).
    expect(terms.closest("main")).not.toHaveClass("justify-center");

    expect(rowsOf(terms)).toEqual([
      ["서비스", "수풀잉"],
      ["학생", "새싹 · st****@example.com"],
      ["플랜", "Basic"],
      ["요금", "월 27,000원"],
      ["결제 주기", "매월 자동결제"],
      ["결제 방법", "카드 또는 App Store"],
      ["해지 방법", GUARDIAN_VIEW.cancelGuide],
      ["환불 기준", `${GUARDIAN_VIEW.refundNotice} 환불정책 보기 (새 탭)`],
    ]);
    const cancelValue = within(terms).getByText(GUARDIAN_VIEW.cancelGuide);
    expect(cancelValue.tagName).toBe("DD");
    expect(cancelValue).not.toHaveClass("sm:whitespace-nowrap");
    const link = within(terms).getByRole("link", { name: /^환불정책 보기/ });
    expect(link).toHaveTextContent("환불정책 보기 (새 탭)");
    expect(link.closest("dd")).not.toHaveClass("sm:whitespace-nowrap");
    expect(link).toHaveAttribute("target", "_blank");
    // 예전 NoticeBox(해지 방법:/환불 기준:)는 없다.
    expect(within(terms).queryByText(/^해지 방법:/)).not.toBeInTheDocument();
  });

  it("6A 제목은 Figma대로 '수풀잉 Basic …'(서버 service 값과 무관), '서비스' 행은 서버 값 그대로", async () => {
    vi.mocked(guardianApi.fetchGuardianConsentView).mockResolvedValue({ ...GUARDIAN_VIEW, service: "수풀잉(PocketQ)" });
    renderApp(["/guardian-consent/tok-6a-title"]);
    const terms = (
      await screen.findByRole("heading", { level: 1, name: "수풀잉 Basic 결제 동의 요청" })
    ).closest("section");
    if (!terms) throw new Error("결제 조건 카드 없음");
    expect(screen.queryByRole("heading", { name: /PocketQ/ })).not.toBeInTheDocument();
    expect(rowsOf(terms)[0]).toEqual(["서비스", "수풀잉(PocketQ)"]);
  });

  it("6B 승인 직후: 설명 2문단 + 동의 일시·동의한 조건 → '동의 철회하기' → 확인 모달(초점 취소, 배경 inert) → 취소하면 버튼으로 초점 복귀 → 철회 → 6D 결과, 토큰은 URL·history·storage·DOM·콘솔에 없다", async () => {
    const consoleSpy = spyConsole();
    try {
      vi.mocked(guardianApi.fetchGuardianConsentView).mockResolvedValue(GUARDIAN_VIEW);
      vi.mocked(guardianApi.decideGuardianConsent).mockResolvedValue({
        state: "approved",
        revokeAvailable: true,
        decidedAt: DECIDED_AT,
        revokeToken: REVOKE_TOKEN,
      });
      vi.mocked(guardianApi.revokeGuardianConsent).mockResolvedValue({
        state: "revoked",
        provider: "apple",
        usableUntil: USABLE_UNTIL,
        revokedAt: REVOKED_AT,
      });
      const router = renderApp(["/guardian-consent/tok-6b"]);
      await approve();

      const title = await screen.findByRole("heading", { level: 1, name: "동의가 완료되었어요" });
      const card = title.closest("section");
      if (!card) throw new Error("결과 카드 없음");
      expect(card).toHaveClass("max-w-[560px]", "gap-4");
      // 결과 카드는 Figma처럼 세로 가운데(오너 확정 2026-12-09) — 6A에서 바뀌면 main 정렬도 바뀐다.
      expect(card.closest("main")).toHaveClass("flex-1", "justify-center");
      // 결정 뒤 결과로 바뀌면 초점은 제목(버튼이 사라져 body로 빠지지 않게, L-1).
      expect(title).toHaveAttribute("tabindex", "-1");
      await waitFor(() => expect(title).toHaveFocus());
      // 두 문단은 카드 직속 <p> 두 개 → 카드 gap-4(16px, Figma M-1).
      const first = within(card).getByText("새싹 님이 이제 Basic 구독을 신청할 수 있어요.");
      const second = within(card).getByText("동의는 이 화면이나 동의 완료 메일의 링크에서 철회할 수 있어요.");
      expect(first.tagName).toBe("P");
      expect(second.tagName).toBe("P");
      expect(first.parentElement).toBe(card);
      expect(second.parentElement).toBe(card);
      expect(first.nextElementSibling).toBe(second);
      expect(rowsOf(card)).toEqual([
        ["동의 일시", "2026년 12월 30일 10:20"],
        ["동의한 조건", "Basic · 월 27,000원 · 매월 자동결제"],
      ]);
      expect(within(card).queryByText(/철회 안내 메일을 보내지 못했어요/)).not.toBeInTheDocument();
      expectTokenNowhere(router, consoleSpy.calls);

      const button = within(card).getByRole("button", { name: "동의 철회하기" });
      expect(button).toHaveClass("bg-brand");
      fireEvent.click(button);
      expect(await screen.findByRole("alertdialog", { name: "동의를 철회할까요?" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "취소" })).toHaveFocus();
      expect(title.closest("main")).toHaveAttribute("inert");
      fireEvent.click(screen.getByRole("button", { name: "취소" }));
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(title.closest("main")).not.toHaveAttribute("inert");
      await waitFor(() => expect(screen.getByRole("button", { name: "동의 철회하기" })).toHaveFocus());
      expect(guardianApi.revokeGuardianConsent).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole("button", { name: "동의 철회하기" }));
      fireEvent.click(await screen.findByRole("button", { name: "철회하기" }));
      const revokedTitle = await screen.findByRole("heading", { level: 1, name: "동의를 철회했어요" });
      await waitFor(() => expect(revokedTitle).toHaveFocus());
      expect(guardianApi.revokeGuardianConsent).toHaveBeenCalledTimes(1);
      expect(guardianApi.revokeGuardianConsent).toHaveBeenCalledWith(REVOKE_TOKEN);
      const revokedCard = revokedTitle.closest("section");
      if (!revokedCard) throw new Error("철회 카드 없음");
      expect(rowsOf(revokedCard)).toEqual([
        ["이용 가능 기간", "1월 29일 자정까지"],
        ["철회 일시", "2026년 12월 30일 10:30"],
      ]);
      expect(within(revokedCard).getByText(/App Store에서 직접 해지해야/)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "동의 철회하기" })).not.toBeInTheDocument();
      expect(router.state.location.pathname).toBe("/guardian-consent/tok-6b");
      expectTokenNowhere(router, consoleSpy.calls);
    } finally {
      consoleSpy.restore();
    }
  });

  it("6B 메일 발송 실패(revokeAvailable false) + 토큰: 이 화면이 유일한 철회 수단이라는 경고, 메일 안내 문단 없음", async () => {
    vi.mocked(guardianApi.fetchGuardianConsentView).mockResolvedValue(GUARDIAN_VIEW);
    vi.mocked(guardianApi.decideGuardianConsent).mockResolvedValue({
      state: "approved",
      revokeAvailable: false,
      decidedAt: DECIDED_AT,
      revokeToken: REVOKE_TOKEN,
    });
    renderApp(["/guardian-consent/tok-mail-failed"]);
    await approve();

    const card = (await screen.findByRole("heading", { level: 1, name: "동의가 완료되었어요" })).closest("section");
    if (!card) throw new Error("결과 카드 없음");
    expect(
      within(card).getByText(
        "철회 안내 메일을 보내지 못했어요. 철회가 필요하면 이 화면을 닫기 전에 철회하거나 고객센터로 문의해 주세요.",
      ),
    ).toBeInTheDocument();
    expect(within(card).queryByText(/동의 완료 메일의 링크에서/)).not.toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "동의 철회하기" })).toBeEnabled();
  });

  it("6B 승인 응답 필드가 잘못된 타입이면(decidedAt 숫자·revokeToken 숫자) 동의 일시 행·철회 버튼 없이 메일 안내", async () => {
    vi.mocked(guardianApi.fetchGuardianConsentView).mockResolvedValue(GUARDIAN_VIEW);
    vi.mocked(guardianApi.decideGuardianConsent).mockResolvedValue({
      state: "approved",
      revokeAvailable: true,
      decidedAt: 1_767_000_000_000,
      revokeToken: 42,
    } as unknown as Awaited<ReturnType<typeof guardianApi.decideGuardianConsent>>);
    renderApp(["/guardian-consent/tok-bad"]);
    await approve();

    const card = (await screen.findByRole("heading", { level: 1, name: "동의가 완료되었어요" })).closest("section");
    if (!card) throw new Error("결과 카드 없음");
    expect(rowsOf(card)).toEqual([["동의한 조건", "Basic · 월 27,000원 · 매월 자동결제"]]);
    expect(within(card).queryByRole("button")).not.toBeInTheDocument();
    expect(
      within(card).getByText("동의를 철회하려면 동의 완료 안내 메일의 철회 링크를 이용해 주세요."),
    ).toBeInTheDocument();
  });

  it("6B 메일 발송 실패인데 철회 토큰도 없으면: 메일 안내 대신 고객센터 문의 안내, 버튼 없음", async () => {
    vi.mocked(guardianApi.fetchGuardianConsentView).mockResolvedValue(GUARDIAN_VIEW);
    vi.mocked(guardianApi.decideGuardianConsent).mockResolvedValue({
      state: "approved",
      revokeAvailable: false,
      decidedAt: DECIDED_AT,
    });
    renderApp(["/guardian-consent/tok-no-path"]);
    await approve();

    const card = (await screen.findByRole("heading", { level: 1, name: "동의가 완료되었어요" })).closest("section");
    if (!card) throw new Error("결과 카드 없음");
    expect(
      within(card).getByText("철회 안내 메일을 보내지 못했어요. 동의를 철회하려면 고객센터로 문의해 주세요."),
    ).toBeInTheDocument();
    expect(within(card).queryByText(/메일의 철회 링크를 이용해/)).not.toBeInTheDocument();
    expect(within(card).queryByText(/이 화면을 닫기 전에/)).not.toBeInTheDocument();
    expect(within(card).queryByRole("button")).not.toBeInTheDocument();
  });

  it("6B 새로고침(조회로 연 approved): 버튼 대신 메일 링크 안내, 동의 일시·동의한 조건은 조회 값", async () => {
    vi.mocked(guardianApi.fetchGuardianConsentView).mockResolvedValue({
      ...GUARDIAN_VIEW,
      state: "approved",
      decidedAt: DECIDED_AT,
    });
    renderApp(["/guardian-consent/tok-reload"]);

    const reloadTitle = await screen.findByRole("heading", { level: 1, name: "동의가 완료되었어요" });
    const card = reloadTitle.closest("section");
    if (!card) throw new Error("결과 카드 없음");
    // 조회로 연 결과는 초점을 옮기지 않는다(제목에 tabindex 없음).
    expect(reloadTitle).not.toHaveAttribute("tabindex");
    expect(reloadTitle).not.toHaveFocus();
    expect(within(card).getByText("새싹 님이 이제 Basic 구독을 신청할 수 있어요.")).toBeInTheDocument();
    expect(
      within(card).getByText("동의를 철회하려면 동의 완료 안내 메일의 철회 링크를 이용해 주세요."),
    ).toBeInTheDocument();
    expect(rowsOf(card)).toEqual([
      ["동의 일시", "2026년 12월 30일 10:20"],
      ["동의한 조건", "Basic · 월 27,000원 · 매월 자동결제"],
    ]);
    expect(screen.queryByRole("button", { name: "동의 철회하기" })).not.toBeInTheDocument();
  });

  it("6B 안 철회: 이미 철회(409)면 행 없는 철회 결과, 연결 실패면 문구 + 버튼 유지(초점 복귀)", async () => {
    const { ApiError } = await import("../shared/api/ApiError");
    vi.mocked(guardianApi.fetchGuardianConsentView).mockResolvedValue(GUARDIAN_VIEW);
    vi.mocked(guardianApi.decideGuardianConsent).mockResolvedValue({
      state: "approved",
      revokeAvailable: true,
      decidedAt: DECIDED_AT,
      revokeToken: REVOKE_TOKEN,
    });
    vi.mocked(guardianApi.revokeGuardianConsent)
      .mockRejectedValueOnce(new ApiError("internal_error", "동의를 철회하지 못했어요.", 500))
      .mockRejectedValueOnce(
        new ApiError("conflict", "이미 철회했어요.", 409, { state: "revoked" }),
      );
    renderApp(["/guardian-consent/tok-409"]);
    await approve();

    fireEvent.click(await screen.findByRole("button", { name: "동의 철회하기" }));
    fireEvent.click(await screen.findByRole("button", { name: "철회하기" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("동의를 철회하지 못했어요.");
    await waitFor(() => expect(screen.getByRole("button", { name: "동의 철회하기" })).toHaveFocus());

    fireEvent.click(screen.getByRole("button", { name: "동의 철회하기" }));
    fireEvent.click(await screen.findByRole("button", { name: "철회하기" }));
    const revokedCard = (
      await screen.findByRole("heading", { level: 1, name: "동의를 철회했어요" })
    ).closest("section");
    if (!revokedCard) throw new Error("철회 카드 없음");
    expect(within(revokedCard).queryByRole("term")).not.toBeInTheDocument();
    expect(guardianApi.revokeGuardianConsent).toHaveBeenNthCalledWith(2, REVOKE_TOKEN);
  });

  it("6C 거절: 결정 응답의 처리 일시 행(조회로 열어도 같은 행), 철회 버튼 없음", async () => {
    vi.mocked(guardianApi.fetchGuardianConsentView).mockResolvedValue(GUARDIAN_VIEW);
    vi.mocked(guardianApi.decideGuardianConsent).mockResolvedValue({
      state: "declined",
      revokeAvailable: false,
      decidedAt: DECIDED_AT,
    });
    renderApp(["/guardian-consent/tok-6c"]);
    fireEvent.change(await screen.findByLabelText("보호자 이름 확인"), { target: { value: "김민수" } });
    fireEvent.click(screen.getByRole("button", { name: "동의하지 않습니다" }));

    const declinedTitle = await screen.findByRole("heading", { level: 1, name: "동의하지 않음으로 처리했어요" });
    await waitFor(() => expect(declinedTitle).toHaveFocus());
    const card = declinedTitle.closest("section");
    if (!card) throw new Error("결과 카드 없음");
    expect(rowsOf(card)).toEqual([["처리 일시", "2026년 12월 30일 10:20"]]);
    expect(card.closest("main")).toHaveClass("justify-center");
    expect(within(card).queryByRole("button")).not.toBeInTheDocument();
    expect(within(card).queryByText(/철회 안내 메일을 보내지 못했어요/)).not.toBeInTheDocument();
  });

  it("6C 조회로 연 거절 상태: 처리 일시 행", async () => {
    vi.mocked(guardianApi.fetchGuardianConsentView).mockResolvedValueOnce({
      ...GUARDIAN_VIEW,
      state: "declined",
      decidedAt: DECIDED_AT,
    });
    renderApp(["/guardian-consent/tok-declined"]);
    const declined = (
      await screen.findByRole("heading", { level: 1, name: "동의하지 않음으로 처리했어요" })
    ).closest("section");
    if (!declined) throw new Error("결과 카드 없음");
    expect(rowsOf(declined)).toEqual([["처리 일시", "2026년 12월 30일 10:20"]]);
  });

  it("6D 조회로 연 철회 상태: 철회 일시 행만(잘못된 타입이면 행 없음)", async () => {
    vi.mocked(guardianApi.fetchGuardianConsentView).mockResolvedValueOnce({
      ...GUARDIAN_VIEW,
      state: "revoked",
      decidedAt: DECIDED_AT,
      revokedAt: REVOKED_AT,
    });
    renderApp(["/guardian-consent/tok-revoked"]);
    const revoked = (
      await screen.findByRole("heading", { level: 1, name: "동의를 철회했어요" })
    ).closest("section");
    if (!revoked) throw new Error("결과 카드 없음");
    expect(rowsOf(revoked)).toEqual([["철회 일시", "2026년 12월 30일 10:30"]]);
    expect(revoked.closest("main")).toHaveClass("justify-center");
  });

  it("6D 조회 철회 상태에서 revokedAt이 잘못된 타입이면 행 없이 제목·설명만", async () => {
    vi.mocked(guardianApi.fetchGuardianConsentView).mockResolvedValueOnce({
      ...GUARDIAN_VIEW,
      state: "revoked",
      revokedAt: 123,
    } as unknown as GuardianConsentView);
    renderApp(["/guardian-consent/tok-revoked-bad"]);
    const revoked = (
      await screen.findByRole("heading", { level: 1, name: "동의를 철회했어요" })
    ).closest("section");
    if (!revoked) throw new Error("결과 카드 없음");
    expect(within(revoked).queryByRole("term")).not.toBeInTheDocument();
  });

  it("6D 철회 링크: 이용 가능 기간(자정 관례)·철회 일시 행, toss면 Apple 안내 없음, 잘못된 타입 행 생략", async () => {
    vi.mocked(guardianApi.revokeGuardianConsent).mockResolvedValue({
      state: "revoked",
      provider: "toss",
      usableUntil: USABLE_UNTIL,
      revokedAt: 99,
    } as unknown as Awaited<ReturnType<typeof guardianApi.revokeGuardianConsent>>);
    renderApp(["/guardian-consent/revoke/rv-6d"]);
    // 철회 링크 화면은 철회 전 안내부터 결과까지 세로 가운데(철회 뒤 카드 위치가 튀지 않게).
    expect((await screen.findByRole("button", { name: "동의 철회하기" })).closest("main")).toHaveClass("justify-center");
    fireEvent.click(await screen.findByRole("button", { name: "동의 철회하기" }));
    fireEvent.click(await screen.findByRole("button", { name: "철회하기" }));
    const revokeTitle = await screen.findByRole("heading", { level: 1, name: "동의를 철회했어요" });
    await waitFor(() => expect(revokeTitle).toHaveFocus());
    const card = revokeTitle.closest("section");
    if (!card) throw new Error("결과 카드 없음");
    expect(rowsOf(card)).toEqual([["이용 가능 기간", "1월 29일 자정까지"]]);
    expect(card.closest("main")).toHaveClass("justify-center");
    expect(within(card).queryByText(/App Store에서 직접 해지해야/)).not.toBeInTheDocument();
  });

  it.each([
    ["guardian_token_expired", 410, "링크가 만료됐어요"],
    ["guardian_token_invalid", 404, "링크를 찾을 수 없어요"],
  ] as const)("%s 결과 카드도 세로 가운데", async (code, status, title) => {
    const { ApiError } = await import("../shared/api/ApiError");
    vi.mocked(guardianApi.fetchGuardianConsentView).mockRejectedValueOnce(new ApiError(code, title, status));
    renderApp([`/guardian-consent/tok-${status}`]);
    const heading = await screen.findByRole("heading", { level: 1, name: title });
    expect(heading.closest("main")).toHaveClass("justify-center");
  });
});
