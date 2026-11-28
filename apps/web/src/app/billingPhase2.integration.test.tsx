import type { AuthChangeEvent, Session } from "@supabase/supabase-js";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import type {
  BillingStatusResponse,
  CheckoutPreviewOpen,
  CheckoutPreviewResponse,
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
    expect(screen.getByRole("link", { name: "마이페이지" })).toHaveAttribute("href", "/mypage");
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
      await screen.findByRole("heading", { level: 1, name: "Basic 구독 신청" }),
    ).toBeInTheDocument();
    expect(billing.postAgeDeclaration).toHaveBeenCalledWith("adult_19_plus");
    expect(screen.getByText("2027년 1월 29일", { selector: "dd" })).toBeInTheDocument();

    const pay = screen.getByRole("button", { name: "동의하고 카드 등록·결제하기" });
    const recurring = screen.getByRole("checkbox", {
      name: "(필수) 정기결제(자동결제)에 동의합니다",
    });
    const terms = screen.getByRole("checkbox", { name: "(필수) 이용약관·환불정책에 동의합니다" });
    expect(recurring).not.toBeChecked();
    expect(terms).not.toBeChecked();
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

    const title = await screen.findByRole("heading", { level: 1, name: "결제를 확인하고 있어요" });
    // 알림은 카드 루트 한 곳만(LoadingMark는 announce=false), aria-busy 없음.
    const statusCard = title.closest('[role="status"]');
    expect(statusCard).toHaveAttribute("aria-live", "polite");
    expect(statusCard).not.toHaveAttribute("aria-busy");
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "동의하고 카드 등록·결제하기" })).toBeDisabled();
    await waitFor(() => expect(billing.confirmCheckout).toHaveBeenCalledTimes(1));
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    await waitFor(() => expect(billing.confirmCheckout).toHaveBeenCalledTimes(2));
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    expect(
      await screen.findByRole("dialog", { name: "Basic 구독이 시작되었어요" }),
    ).toBeInTheDocument();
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
        await screen.findByRole("heading", { level: 1, name: "결제를 다시 시도해 주세요" }),
      ).toBeInTheDocument();
      expect(screen.getByText("신한 ****123*")).toBeInTheDocument();
    }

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
      await waitFor(() => expect(billing.retryCheckout).toHaveBeenCalledTimes(1));
      await act(() => vi.advanceTimersByTimeAsync(3_000));
      expect(
        await screen.findByRole("dialog", { name: "Basic 구독이 시작되었어요" }),
      ).toBeInTheDocument();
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
        screen.getByRole("checkbox", { name: "(필수) 이용약관·환불정책에 동의합니다" }),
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
      await screen.findByRole("heading", { level: 1, name: "Basic 구독 신청" });
      fireEvent.click(
        screen.getByRole("checkbox", { name: "(필수) 정기결제(자동결제)에 동의합니다" }),
      );
      fireEvent.click(
        screen.getByRole("checkbox", { name: "(필수) 이용약관·환불정책에 동의합니다" }),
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
        await screen.findByRole("heading", { level: 1, name: "보호자 동의를 기다리고 있어요" }),
      ).toBeInTheDocument();
      await waitFor(() => expect(billing.fetchGuardianConsentCurrent).toHaveBeenCalledTimes(1));
      expect(await screen.findByText("g***@example.com")).toBeInTheDocument();

      approve();
      await act(() => vi.advanceTimersByTimeAsync(29_000));
      expect(billing.fetchGuardianConsentCurrent).toHaveBeenCalledTimes(1);
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(
        await screen.findByRole("heading", { level: 1, name: "Basic 구독 신청" }),
      ).toBeInTheDocument();
      expect(billing.fetchGuardianConsentCurrent).toHaveBeenCalledTimes(2);
    });

    it("보호자 대기: 탭이 다시 보이면(visibilitychange) 바로 조회해 approved면 구독 신청 화면으로", async () => {
      const approve = guardianPendingThenApproved();
      renderApp(["/billing/subscribe"]);
      await screen.findByRole("heading", { level: 1, name: "보호자 동의를 기다리고 있어요" });
      await waitFor(() => expect(billing.fetchGuardianConsentCurrent).toHaveBeenCalledTimes(1));

      approve();
      const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(
        await screen.findByRole("heading", { level: 1, name: "Basic 구독 신청" }),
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
