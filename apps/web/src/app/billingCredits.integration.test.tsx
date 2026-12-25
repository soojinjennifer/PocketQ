import type { AuthChangeEvent, Session } from "@supabase/supabase-js";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import type {
  BillingStatusResponse,
  CheckoutPreviewOpen,
  CreditCheckoutPreviewOpen,
  CreditCheckoutResult,
  CreditCheckoutStartResponse,
} from "shared-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "../features/auth/AuthProvider";
import { CREDIT_RETURN_STORAGE_KEY } from "../features/billing/credits/creditChargeReturn";
import { ApiError } from "../shared/api/ApiError";
import type { SolveStreamEvent } from "../shared/api/solveProblem";
import { supabase } from "../shared/lib/supabase/client";
import { createFakeSession, type AuthStateListener } from "../test/supabaseTestUtils";
import { routeConfig } from "./routes";

/**
 * 크레딧 충전 C4 웹 통합 테스트(계획 `.omc/plans/c4_credit_web_plan.md` §7 ①~⑧). 실제 `routeConfig` + `createMemoryRouter` +
 * `AuthProvider`를 통과시키고 API 모듈과 토스 SDK만 스텁한다(실제 토스·Supabase 호출 없음, 키 없음).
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
vi.mock("../shared/api/recognizeProblem", () => ({ recognizeProblem: vi.fn() }));
vi.mock("../shared/api/solveProblem", () => ({ solveProblemStream: vi.fn() }));
vi.mock("../shared/api/suggestedQuestions", () => ({ getSuggestedQuestions: vi.fn().mockResolvedValue({ questions: [] }) }));
vi.mock("../shared/api/chatMessage", () => ({ sendChatMessage: vi.fn() }));

vi.mock("../shared/api/billingCheckout", () => ({
  fetchCheckoutPreview: vi.fn(),
  postAgeDeclaration: vi.fn(),
  requestGuardianConsent: vi.fn(),
  fetchGuardianConsentCurrent: vi.fn(),
  startCheckout: vi.fn(),
  confirmCheckout: vi.fn(),
  retryCheckout: vi.fn(),
}));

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

vi.mock("../shared/api/billingCredits", () => ({
  fetchCreditCheckoutPreview: vi.fn(),
  startCreditCheckout: vi.fn(),
  confirmCreditCheckout: vi.fn(),
  abortCreditCheckout: vi.fn(),
  fetchCreditOrder: vi.fn(),
  changedCreditConditions: vi.fn(),
  postCreditAgeDeclaration: vi.fn(),
  fetchCreditHistory: vi.fn(),
  requestCreditGuardianConsent: vi.fn(),
  fetchCreditGuardianCurrent: vi.fn(),
}));

const requestBillingAuth = vi.fn<() => Promise<void>>();
const requestPayment = vi.fn<(request: unknown) => Promise<void>>();
vi.mock("../features/billing/tossSdk", () => ({
  TOSS_SDK_URL: "https://js.tosspayments.com/v2/standard",
  loadTossPayments: vi.fn(() => Promise.resolve({ payment: () => ({ requestBillingAuth, requestPayment }) })),
}));

const { fetchBillingStatus } = await import("../shared/api/billingStatus");
const billing = await import("../shared/api/billingCheckout");
const credits = await import("../shared/api/billingCredits");
const { loadTossPayments } = await import("../features/billing/tossSdk");
const { recognizeProblem } = await import("../shared/api/recognizeProblem");
const { solveProblemStream } = await import("../shared/api/solveProblem");

const ORDER_ID = `cr_${"a".repeat(32)}`;
const SUCCESS_URL = `/billing/credits/success?paymentKey=pk_test_1&orderId=${ORDER_ID}&amount=30000`;
const FAIL_URL = `/billing/credits/fail?creditOrderId=${ORDER_ID}&code=PAY_PROCESS_CANCELED&message=${encodeURIComponent("사용자가 결제를 취소했어요")}`;

function statusOf(overrides: Partial<BillingStatusResponse> = {}): BillingStatusResponse {
  return {
    entitlement: "expired",
    canUseAi: false,
    freeAccessEndAt: "2026-12-29T15:00:00.000Z",
    trialEndsAt: null,
    openPromoEndAt: "2026-12-29T15:00:00.000Z",
    notice: { kind: "expired", message: "무료 체험이 종료되었어요. Basic으로 학습을 이어가세요." },
    subscription: null,
    serverNow: "2026-12-30T03:00:00.000Z",
    checkoutAvailable: true,
    ...overrides,
  };
}

const BASIC_PREVIEW: CheckoutPreviewOpen = {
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

const CREDIT_PREVIEW: CreditCheckoutPreviewOpen = {
  available: true,
  blocker: null,
  ageDeclaration: "adult_19_plus",
  balance: { balance: 30, paidBalance: 30, bonusBalance: 0, problems: 3 },
  creditsPerProblem: 10,
  wonPerCredit: 100,
  packs: [
    { id: "credit_10000", name: "충전권 10,000원", amount: 10000, credits: 100, bonusCredits: 0, totalCredits: 100, problems: 10 },
    { id: "credit_30000", name: "충전권 30,000원", amount: 30000, credits: 300, bonusCredits: 20, totalCredits: 320, problems: 32 },
    { id: "credit_50000", name: "충전권 50,000원", amount: 50000, credits: 500, bonusCredits: 50, totalCredits: 550, problems: 55 },
  ],
  notices: ["먼저 충전한 크레딧부터 써요.", "크레딧은 충전한 날부터 1년 동안 쓸 수 있어요. 1년이 지나면 그 충전에서 남은 크레딧은 사라지고 환불도 받을 수 없어요.", "보너스 크레딧은 현금으로 환불되지 않아요.", "만 19세 미만이면 보호자 동의가 있어야 충전할 수 있어요."],
  creditRefundNotice: "충전일부터 7일 안에 하나도 쓰지 않았다면 전액 환불돼요.",
  refundPolicyUrl: "/terms-v1.2.html#refund",
  noChargeNotice: null,
  termsVersion: "terms-v1.2",
  refundPolicyVersion: "refund-v1",
  pricingVersion: "cpp10-wpc100",
};

const START_RESPONSE: CreditCheckoutStartResponse = {
  orderId: ORDER_ID,
  amount: 30000,
  orderName: "충전권 30,000원",
  customerKey: "cust-1",
  clientKey: "test_ck_stub",
  successUrl: "https://app.test/billing/credits/success",
  failUrl: `https://app.test/billing/credits/fail?creditOrderId=${ORDER_ID}`,
};

const SUCCEEDED: CreditCheckoutResult = {
  outcome: "succeeded",
  order: { orderId: ORDER_ID, amount: 30000, credits: 300, bonusCredits: 20 },
  balance: { balance: 350, paidBalance: 330, bonusBalance: 20 },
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
  const view = render(strict ? <StrictMode>{tree}</StrictMode> : tree);
  return { router, ...view };
}

function seedReturn(returnTo: string) {
  window.sessionStorage.setItem(
    CREDIT_RETURN_STORAGE_KEY,
    JSON.stringify({ [ORDER_ID]: { returnTo, savedAt: Date.now() } }),
  );
}

/** `useId` 값(렌더마다 다름)만 지운 DOM — 구조·문구·클래스 비교용. */
function withoutIds(html: string): string {
  return html.replace(/_r_[0-9a-z]+_/g, "_id_");
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(credits.confirmCreditCheckout).mockReset();
  vi.mocked(credits.fetchCreditCheckoutPreview).mockReset();
  window.sessionStorage.clear();
  authListeners = [];
  vi.mocked(supabase.auth.onAuthStateChange).mockImplementation((callback) => {
    authListeners.push(callback);
    return {
      data: { subscription: { id: "test-subscription", callback: () => {}, unsubscribe: vi.fn() } },
    };
  });
  requestPayment.mockResolvedValue(undefined);
  vi.mocked(fetchBillingStatus).mockResolvedValue(statusOf());
  vi.mocked(billing.fetchCheckoutPreview).mockResolvedValue(BASIC_PREVIEW);
  vi.mocked(credits.fetchCreditCheckoutPreview).mockResolvedValue(CREDIT_PREVIEW);
  vi.mocked(credits.startCreditCheckout).mockResolvedValue(START_RESPONSE);
  vi.mocked(credits.abortCreditCheckout).mockResolvedValue({ orderId: ORDER_ID, status: "failed" });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("크레딧 충전 C4 — 웹 통합", () => {
  it("① 설정 '크레딧 충전' 행 → 12B → 충전권·동의 → 토스 requestPayment(서버 금액·URL), returnTo 기억", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    const { router } = renderApp(["/settings"]);

    const row = await screen.findByRole("link", { name: "크레딧 충전 3문제 · 30크레딧" });
    expect(row).toHaveAttribute("href", "/billing/credits?returnTo=/settings");
    fireEvent.click(row);

    expect(await screen.findByRole("heading", { level: 1, name: "크레딧 충전" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/billing/credits");
    expect(screen.getByRole("heading", { level: 2, name: "충전권" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "충전권 선택" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "결제 전 확인" })).toBeInTheDocument();
    expect(within(screen.getByRole("banner")).getByRole("link", { name: "설정" })).toHaveAttribute("href", "/settings");
    // 미리보기는 게이트가 한 번만 부른다(화면이 다시 부르지 않음). 설정 행 1회 + 12B 1회.
    expect(credits.fetchCreditCheckoutPreview).toHaveBeenCalledTimes(2);

    const group = screen.getByRole("radiogroup", { name: "충전권 선택" });
    expect(group).toHaveAccessibleDescription("1문제 = 10크레딧 = 1,000원 · 사진 인식은 무료예요.");
    const radios = within(group).getAllByRole("radio");
    expect(radios).toHaveLength(3);
    for (const radio of radios) expect(radio).not.toBeChecked();
    expect(screen.getByText("3문제 · 30크레딧", { selector: "dd" })).toBeInTheDocument();
    // 선택 전: 카드 2는 그대로, 금액 의존 값 "-", 버튼 비활성 + 사유.
    const pay = screen.getByRole("button", { name: "동의하고 결제하기" });
    expect(pay).toBeDisabled();
    expect(pay).toHaveAccessibleDescription("충전권을 고르고 두 항목에 모두 동의하면 결제할 수 있어요");
    expect(screen.getAllByText("-", { selector: "dd" })).toHaveLength(2);

    fireEvent.click(screen.getByRole("radio", { name: "32문제 30,000원 · 300크레딧 + 보너스 20크레딧" }));
    expect(screen.getByText("30,000원", { selector: "dd" })).toBeInTheDocument();
    expect(screen.getByText("300크레딧 + 보너스 20크레딧", { selector: "dd" })).toBeInTheDocument();
    expect(pay).toHaveAccessibleDescription("두 항목에 모두 동의하면 결제할 수 있어요");
    // 고지: 서버 줄 그대로 + 환불 줄(새 탭 링크). 미차감 안내는 null이라 없다.
    expect(screen.getByText("크레딧은 충전한 날부터 1년 동안 쓸 수 있어요. 1년이 지나면 그 충전에서 남은 크레딧은 사라지고 환불도 받을 수 없어요.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "환불정책 보기 (새 탭)" })).toHaveAttribute("href", "/terms-v1.2.html#refund");
    expect(screen.queryByText(/차감되지 않아요/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("checkbox", { name: "(필수) 충전 조건을 확인했습니다" }));
    expect(pay).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "(필수) 이용약관·환불정책에 동의합니다 (v1.2)" }));
    expect(pay).toBeEnabled();

    fireEvent.click(pay);
    fireEvent.click(pay);
    await waitFor(() => expect(requestPayment).toHaveBeenCalledTimes(1));
    expect(credits.startCreditCheckout).toHaveBeenCalledTimes(1);
    expect(credits.startCreditCheckout).toHaveBeenCalledWith({
      packId: "credit_30000",
      agreeConditions: true,
      agreeTermsRefund: true,
      shownAmount: 30000,
      shownCredits: 320,
      shownCreditsPerProblem: 10,
      shownTermsVersion: "terms-v1.2",
      shownPricingVersion: "cpp10-wpc100",
    });
    expect(loadTossPayments).toHaveBeenCalledWith("test_ck_stub");
    expect(requestPayment).toHaveBeenCalledWith({
      method: "CARD",
      amount: { currency: "KRW", value: 30000 },
      orderId: ORDER_ID,
      orderName: "충전권 30,000원",
      successUrl: "https://app.test/billing/credits/success",
      failUrl: `https://app.test/billing/credits/fail?creditOrderId=${ORDER_ID}`,
    });
    const stored = JSON.parse(window.sessionStorage.getItem(CREDIT_RETURN_STORAGE_KEY) ?? "{}") as Record<string, { returnTo: string }>;
    expect(stored[ORDER_ID]?.returnTo).toBe("/settings");
    expect(credits.abortCreditCheckout).not.toHaveBeenCalled();
  });

  it("② success → confirm 1회(StrictMode) → 처리 중에서 성공 팝업으로 초점 이동 → '마이페이지로'(returnTo 라벨)는 returnTo로 replace", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    seedReturn("/mypage");
    const pending = deferred<CreditCheckoutResult>();
    vi.mocked(credits.confirmCreditCheckout).mockReturnValue(pending.promise);

    const { router } = renderApp([SUCCESS_URL], { strict: true });
    const processing = await screen.findByRole("dialog", { name: "결제를 확인하고 있어요" });
    expect(within(processing).getByRole("button", { name: "동의하고 결제하기" })).toBeDisabled();
    expect(within(processing).getByRole("status")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "크레딧 충전" }).closest("main")).toHaveAttribute("inert");
    expect(within(screen.getByRole("banner")).getByRole("link", { name: "마이페이지" })).toHaveAttribute("href", "/mypage");

    await act(async () => {
      pending.resolve(SUCCEEDED);
      await pending.promise;
    });
    const dialog = await screen.findByRole("dialog", { name: "크레딧을 충전했어요" });
    // Figma `608:484`: 설명 한 줄.
    expect(dialog).toHaveAccessibleDescription("300크레딧 + 보너스 20크레딧을 충전했어요. 지금 잔액은 350크레딧이에요.");
    expect(screen.queryByRole("dialog", { name: "결제를 확인하고 있어요" })).not.toBeInTheDocument();
    const ok = within(dialog).getByRole("button", { name: "마이페이지로" });
    await waitFor(() => expect(ok).toHaveFocus());
    expect(credits.confirmCreditCheckout).toHaveBeenCalledTimes(1);
    expect(credits.confirmCreditCheckout).toHaveBeenCalledWith({ orderId: ORDER_ID, paymentKey: "pk_test_1", amount: 30000 });

    fireEvent.click(ok);
    await waitFor(() => expect(router.state.location.pathname).toBe("/mypage"));
    expect(router.state.historyAction).toBe("REPLACE");
    expect(window.sessionStorage.getItem(CREDIT_RETURN_STORAGE_KEY)).toBeNull();
  });

  it("③ confirm processing → 주문 조회 → succeeded(새로고침해도 서버 멱등)", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    vi.mocked(credits.confirmCreditCheckout).mockResolvedValue({ outcome: "processing" });
    vi.mocked(credits.fetchCreditOrder).mockResolvedValue({
      orderId: ORDER_ID,
      status: "paid",
      amount: 30000,
      credits: 300,
      bonusCredits: 20,
      outcome: "succeeded",
      balance: { balance: 320, paidBalance: 300, bonusBalance: 20 },
    });

    renderApp([SUCCESS_URL]);
    const dialog = await screen.findByRole("dialog", { name: "크레딧을 충전했어요" });
    expect(dialog).toHaveTextContent("지금 잔액은 320크레딧이에요.");
    expect(within(dialog).getByRole("button", { name: "설정으로" })).toBeInTheDocument();
    expect(credits.fetchCreditOrder).toHaveBeenCalledWith(ORDER_ID);
    expect(credits.confirmCreditCheckout).toHaveBeenCalledTimes(1);
    // returnTo가 없으면 기본 설정으로.
    expect(within(screen.getByRole("banner")).getByRole("link", { name: "설정" })).toHaveAttribute("href", "/settings");
  });

  it("④ fail → abort 1회(토스 쿼리 그대로) → 실패 팝업(토스 문구) → '다시 시도'는 12B로", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    seedReturn("/settings");

    const { router } = renderApp([FAIL_URL], { strict: true });
    const dialog = await screen.findByRole("alertdialog", { name: "충전이 완료되지 않았어요" });
    expect(dialog).toHaveTextContent("사용자가 결제를 취소했어요");
    expect(credits.abortCreditCheckout).toHaveBeenCalledTimes(1);
    expect(credits.abortCreditCheckout).toHaveBeenCalledWith({
      creditOrderId: ORDER_ID,
      code: "PAY_PROCESS_CANCELED",
      message: "사용자가 결제를 취소했어요",
    });
    expect(credits.confirmCreditCheckout).not.toHaveBeenCalled();
    const retry = within(dialog).getByRole("button", { name: "다시 시도" });
    await waitFor(() => expect(retry).toHaveFocus());

    fireEvent.click(retry);
    await waitFor(() => expect(router.state.location.pathname).toBe("/billing/credits"));
    expect(router.state.location.search).toBe("?returnTo=/settings");
    expect(await screen.findByRole("heading", { level: 1, name: "크레딧 충전" })).toBeInTheDocument();
  });

  it("④-2 fail 주소의 creditOrderId 형식이 틀리면 API 없이 실패만", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    renderApp(["/billing/credits/fail?creditOrderId=pq_bad&message=x"]);
    expect(await screen.findByRole("alertdialog", { name: "충전이 완료되지 않았어요" })).toHaveTextContent("x");
    expect(credits.abortCreditCheckout).not.toHaveBeenCalled();
  });

  it("④-3 지급 전 취소·환불된 주문(409 not_payable → 주문 canceled)은 '취소된 충전 결제' 안내(성공처럼 보이지 않음)", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    vi.mocked(credits.confirmCreditCheckout).mockRejectedValue(
      new ApiError("credit_order_not_payable", "이 충전 주문은 결제할 수 없어요.", 409, { status: "canceled" }),
    );
    vi.mocked(credits.fetchCreditOrder).mockResolvedValue({
      orderId: ORDER_ID,
      status: "canceled",
      amount: 30000,
      credits: 300,
      bonusCredits: 20,
      balance: { balance: 0, paidBalance: 0, bonusBalance: 0 },
    });
    renderApp([SUCCESS_URL]);
    expect(await screen.findByRole("alertdialog", { name: "취소된 충전 결제예요" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "크레딧을 충전했어요" })).not.toBeInTheDocument();
  });

  it("⑤ 크레딧 꺼짐(available:false): 12B 주소는 없는 페이지, 설정·마이페이지에 크레딧 진입점 없음, 설정 DOM은 조회 실패 때와 같다", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    vi.mocked(credits.fetchCreditCheckoutPreview).mockResolvedValue({ available: false });

    const direct = renderApp(["/billing/credits?returnTo=/settings"]);
    expect(await screen.findByText("페이지를 찾을 수 없습니다")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "크레딧 충전" })).not.toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    direct.unmount();

    const off = renderApp(["/settings"]);
    expect(await screen.findByRole("link", { name: /^구독 신청/ })).toBeInTheDocument();
    await waitFor(() => expect(credits.fetchCreditCheckoutPreview).toHaveBeenCalledTimes(2));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText(/크레딧/)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /크레딧/ })).not.toBeInTheDocument();
    const offHtml = withoutIds(off.container.innerHTML);
    off.unmount();

    // 기준: 크레딧 API가 아예 없는(배포 전 404) 경우 — 크레딧 행이 끼어들지 않은 설정 DOM.
    vi.mocked(credits.fetchCreditCheckoutPreview).mockRejectedValue(new ApiError("internal_error", "없음", 404));
    const baseline = renderApp(["/settings"]);
    expect(await screen.findByRole("link", { name: /^구독 신청/ })).toBeInTheDocument();
    await waitFor(() => expect(credits.fetchCreditCheckoutPreview).toHaveBeenCalledTimes(3));
    await act(async () => {
      await Promise.resolve();
    });
    expect(withoutIds(baseline.container.innerHTML)).toBe(offHtml);
    baseline.unmount();

    vi.mocked(credits.fetchCreditCheckoutPreview).mockResolvedValue({ available: false });
    renderApp(["/mypage"]);
    expect(await screen.findByText("무료 체험이 종료되었어요. Basic으로 학습을 이어가세요.")).toBeInTheDocument();
    expect(screen.queryByText(/크레딧/)).not.toBeInTheDocument();
    expect(document.querySelector('a[href^="/billing/credits"]')).toBeNull();
  });

  it("⑥ 만 19세 미만(본인확인 전): 안내만 — 충전권·동의·결제 버튼은 DOM에 없다", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    vi.mocked(credits.fetchCreditCheckoutPreview).mockResolvedValue({
      ...CREDIT_PREVIEW,
      ageDeclaration: "minor_under_19",
      blocker: "guardian_verification_unavailable",
    });
    renderApp(["/billing/credits?returnTo=/settings"]);
    expect(await screen.findByRole("heading", { name: "만 19세 미만은 지금 충전할 수 없어요" })).toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "동의하고 결제하기" })).not.toBeInTheDocument();
    expect(screen.queryByText(/문제 ·/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "설정으로" })).toBeInTheDocument();
  });

  it("⑥-2 연령 미신고: 충전용 연령 단계 → 충전용 신고 API(구독 판매가 닫혀 있어도 됨) → 미리보기 재조회로 충전 화면", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    let declared = false;
    vi.mocked(credits.fetchCreditCheckoutPreview).mockImplementation(() =>
      Promise.resolve(declared ? CREDIT_PREVIEW : { ...CREDIT_PREVIEW, ageDeclaration: null, blocker: "age_declaration_required" }),
    );
    vi.mocked(credits.postCreditAgeDeclaration).mockImplementation(() => {
      declared = true;
      return Promise.resolve({ declaration: "adult_19_plus", declaredAt: "2026-12-30T03:00:00.000Z" });
    });
    renderApp(["/billing/credits?returnTo=/settings"]);
    expect(await screen.findByRole("heading", { level: 1, name: "충전하기 전에 나이를 확인할게요" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: /^만 19세 이상이에요 바로 크레딧을 충전할 수 있어요/ }));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    expect(await screen.findByRole("heading", { level: 1, name: "크레딧 충전" })).toBeInTheDocument();
    expect(credits.postCreditAgeDeclaration).toHaveBeenCalledWith("adult_19_plus");
    expect(billing.postAgeDeclaration).not.toHaveBeenCalled();
  });

  it("⑦ 409 credit_conditions_changed: 미리보기 재조회, 충전권 유지, 동의 해제, 서버 문구 + 해제 안내(초점 이동 없음)", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    vi.mocked(credits.startCreditCheckout).mockRejectedValue(
      new ApiError("credit_conditions_changed", "충전 조건이 바뀌었어요. 바뀐 내용을 확인한 뒤 다시 결제해 주세요.", 409, {
        packId: "credit_30000",
        amount: 30000,
        credits: 300,
        creditsPerProblem: 12,
        termsVersion: "terms-v1.2",
        pricingVersion: "cpp12-wpc100",
      }),
    );
    renderApp(["/billing/credits?returnTo=/settings"]);
    const pack = await screen.findByRole("radio", { name: /^32문제/ });
    fireEvent.click(pack);
    const conditions = screen.getByRole("checkbox", { name: "(필수) 충전 조건을 확인했습니다" });
    const terms = screen.getByRole("checkbox", { name: "(필수) 이용약관·환불정책에 동의합니다 (v1.2)" });
    fireEvent.click(conditions);
    fireEvent.click(terms);
    vi.mocked(credits.fetchCreditCheckoutPreview).mockResolvedValue({ ...CREDIT_PREVIEW, creditsPerProblem: 12, pricingVersion: "cpp12-wpc100" });
    const pay = screen.getByRole("button", { name: "동의하고 결제하기" });
    pay.focus();
    fireEvent.click(pay);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("충전 조건이 바뀌었어요. 바뀐 내용을 확인한 뒤 다시 결제해 주세요.");
    expect(alert).toHaveTextContent("동의를 해제했어요");
    await waitFor(() => expect(credits.fetchCreditCheckoutPreview).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("1문제 = 12크레딧 = 1,200원 · 사진 인식은 무료예요.")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /^32문제/ })).toBeChecked();
    expect(conditions).not.toBeChecked();
    expect(terms).not.toBeChecked();
    expect(pay).toBeDisabled();
    expect(requestPayment).not.toHaveBeenCalled();
  });

  it("⑦-2 결제창 닫힘(SDK reject) → 주문 abort 1회, 다시 누를 수 있다", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    requestPayment.mockRejectedValueOnce(new Error("USER_CANCEL"));
    renderApp(["/billing/credits?returnTo=/settings"]);
    fireEvent.click(await screen.findByRole("radio", { name: /^10문제 10,000원 · 100크레딧$/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: "(필수) 충전 조건을 확인했습니다" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "(필수) 이용약관·환불정책에 동의합니다 (v1.2)" }));
    vi.mocked(credits.startCreditCheckout).mockResolvedValue({ ...START_RESPONSE, amount: 10000, orderName: "충전권 10,000원" });
    fireEvent.click(screen.getByRole("button", { name: "동의하고 결제하기" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("결제가 진행되지 않았어요");
    expect(credits.abortCreditCheckout).toHaveBeenCalledTimes(1);
    expect(credits.abortCreditCheckout).toHaveBeenCalledWith({ creditOrderId: ORDER_ID });
    expect(screen.getByRole("button", { name: "동의하고 결제하기" })).toBeEnabled();
  });

  it("⑧ 비로그인으로 success에 오면 로그인 뒤 같은 URL로 돌아와 confirm 1회", async () => {
    startWith(null);
    const session = createFakeSession({ user_metadata: { nickname: "새싹", grade: "H1" } });
    vi.mocked(supabase.auth.signInWithPassword).mockImplementation(() => {
      emitAuthChange("SIGNED_IN", session);
      return Promise.resolve({ data: { user: session.user, session }, error: null } as Awaited<
        ReturnType<typeof supabase.auth.signInWithPassword>
      >);
    });
    vi.mocked(credits.confirmCreditCheckout).mockResolvedValue(SUCCEEDED);

    const { router } = renderApp([SUCCESS_URL]);
    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    expect(router.state.location.state).toEqual({ returnTo: SUCCESS_URL });
    expect(credits.confirmCreditCheckout).not.toHaveBeenCalled();

    fireEvent.change(await screen.findByLabelText("이메일"), { target: { value: "student@example.com" } });
    fireEvent.change(screen.getByLabelText("비밀번호"), { target: { value: "pw" } });
    fireEvent.click(screen.getByRole("button", { name: "이메일로 계속하기" }));
    fireEvent.click(await screen.findByRole("button", { name: "계속하기" }));

    await waitFor(() =>
      expect(`${router.state.location.pathname}${router.state.location.search}`).toBe(SUCCESS_URL),
    );
    expect(await screen.findByRole("dialog", { name: "크레딧을 충전했어요" })).toBeInTheDocument();
    expect(credits.confirmCreditCheckout).toHaveBeenCalledTimes(1);
  });
});

describe("크레딧 사용 내역(11B 임시 틀)", () => {
  it("설정 '크레딧 사용 내역' 행 → 내역 표(최신순, 부호·잔액) → 더 보기", async () => {
    vi.mocked(credits.fetchCreditHistory)
      .mockResolvedValueOnce({
        items: [
          { id: "l3", occurredAt: "2026-12-22T05:10:00.000Z", kind: "use", label: "문제 풀이", delta: -10, balanceAfter: 310 },
          { id: "l1", occurredAt: "2026-12-22T05:00:00.000Z", kind: "charge", label: "충전", delta: 320, balanceAfter: 320 },
        ],
        nextCursor: "c1",
      })
      .mockResolvedValueOnce({
        items: [{ id: "l0", occurredAt: "2026-12-21T05:00:00.000Z", kind: "adjust", label: "지급", delta: 1000, balanceAfter: 1000 }],
        nextCursor: null,
      });
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    const { router } = renderApp(["/settings"]);

    const row = await screen.findByRole("link", { name: "크레딧 사용 내역" });
    expect(row).toHaveAttribute("href", "/billing/credits/history");
    fireEvent.click(row);

    expect(await screen.findByRole("heading", { level: 1, name: "크레딧 사용 내역" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/billing/credits/history");
    const table = screen.getByRole("table", { name: "크레딧 사용 내역" });
    const bodyRows = within(table).getAllByRole("row").slice(1);
    expect(bodyRows.map((r) => within(r).getAllByRole("cell").map((c) => c.textContent))).toEqual([
      ["2026.12.22 14:10", "문제 풀이", "−10", "310"],
      ["2026.12.22 14:00", "충전", "+320", "320"],
    ]);

    fireEvent.click(screen.getByRole("button", { name: "더 보기" }));
    expect(await screen.findByRole("cell", { name: "지급" })).toBeInTheDocument();
    expect(credits.fetchCreditHistory).toHaveBeenLastCalledWith("c1");
    expect(screen.queryByRole("button", { name: "더 보기" })).not.toBeInTheDocument();
  });

  it("내역이 없으면 빈 상태 한 줄", async () => {
    vi.mocked(credits.fetchCreditHistory).mockResolvedValue({ items: [], nextCursor: null });
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    renderApp(["/billing/credits/history"]);
    expect(await screen.findByText("크레딧 내역이 없어요")).toBeInTheDocument();
  });
});

describe("402 결제 유도 팝업의 크레딧 형태(BILL-12A·12D) — 웹 통합", () => {
  const EXPIRED_MESSAGE = "무료 체험이 종료되었어요. Basic으로 학습을 이어가세요.";
  const PLAN_CHOICE_TITLE = "계속 풀려면 이용 방법을 골라 주세요";
  const EXHAUSTED_TITLE = "크레딧이 부족해요";
  const RECOGNIZED = { problemId: "problem-1", recognizedText: "x+1=2", recognizedLatex: null, createdAt: "2026-12-30T00:00:00.000Z" };
  const LOW_BALANCE: CreditCheckoutPreviewOpen = {
    ...CREDIT_PREVIEW,
    balance: { balance: 5, paidBalance: 5, bonusBalance: 0, problems: 0 },
  };

  const trialEnded = () => new ApiError("subscription_required", EXPIRED_MESSAGE, 402, { reason: "trial_ended" });
  const creditsExhausted = () => new ApiError("subscription_required", "크레딧이 부족해요.", 402, { reason: "credits_exhausted" });

  beforeEach(() => {
    vi.mocked(recognizeProblem).mockReset();
    vi.mocked(solveProblemStream).mockReset();
    startWith(createFakeSession({ user_metadata: { nickname: "새싹", grade: "M2" } }));
    const ctx = { setTransform: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn(), translate: vi.fn(), drawImage: vi.fn(), fill: vi.fn(), fillStyle: "", globalCompositeOperation: "source-over" };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ctx as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function toBlob(this: HTMLCanvasElement, callback: BlobCallback) {
      callback(new Blob(["x"], { type: "image/jpeg" }));
    });
    vi.stubGlobal("ResizeObserver", class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    });
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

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

  // 스트림을 열기 전 응답 오류(`!response.ok` → ApiError)로 끝나는 solve.
  async function* failsBeforeOpen(error: Error): AsyncGenerator<SolveStreamEvent> {
    await Promise.resolve();
    throw error;
  }

  async function reachLandscapeSolve402(error: Error) {
    vi.mocked(recognizeProblem).mockResolvedValue(RECOGNIZED);
    vi.mocked(solveProblemStream).mockImplementation(() => failsBeforeOpen(error));
    const view = renderApp(["/solve/pencilcanvas"]);
    await writeProblem(view.container);
    fireEvent.click(screen.getByRole("button", { name: "문제 인식하기" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "아직 못 풀겠어요" })).not.toBeDisabled());
    fireEvent.click(screen.getByRole("button", { name: "아직 못 풀겠어요" }));
    return view;
  }

  it("(a) pencilcanvas 인식 402 → 12A → 충전하기 → 12B('문제 풀기') → 토스 → 12C '문제 풀기로' → 새 입력(필기·사진 없음, D-C4)", async () => {
    vi.mocked(recognizeProblem).mockRejectedValue(trialEnded());
    vi.mocked(credits.confirmCreditCheckout).mockResolvedValue(SUCCEEDED);
    const { router, container } = renderApp(["/solve/pencilcanvas"]);
    await writeProblem(container);
    // 필기가 있으면 "문제 인식하기"가 활성 — 돌아온 뒤 비활성이면 필기가 비워진 것이다.
    expect(screen.getByRole("button", { name: "문제 인식하기" })).not.toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "문제 인식하기" }));

    const dialog = await screen.findByRole("dialog", { name: PLAN_CHOICE_TITLE });
    expect(within(dialog).getByRole("region", { name: "Basic 월정액" })).toHaveTextContent("월 27,000원");
    const creditCard = within(dialog).getByRole("region", { name: "크레딧 충전" });
    expect(creditCard).toHaveTextContent("10,000원부터");
    expect(creditCard).toHaveTextContent("문제 1개 = 10크레딧(1,000원) · 결제일부터 1년 이용");
    expect(screen.queryByText("문제를 인식하지 못했습니다")).toBeNull();

    fireEvent.click(within(creditCard).getByRole("button", { name: "충전하기" }));
    expect(await screen.findByRole("heading", { level: 1, name: "크레딧 충전" })).toBeInTheDocument();
    expect(`${router.state.location.pathname}${router.state.location.search}`).toBe("/billing/credits?returnTo=/solve/pencilcanvas");
    expect(within(screen.getByRole("banner")).getByRole("link", { name: "문제 풀기" })).toHaveAttribute("href", "/solve/pencilcanvas");

    fireEvent.click(screen.getByRole("radio", { name: "32문제 30,000원 · 300크레딧 + 보너스 20크레딧" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "(필수) 충전 조건을 확인했습니다" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "(필수) 이용약관·환불정책에 동의합니다 (v1.2)" }));
    fireEvent.click(screen.getByRole("button", { name: "동의하고 결제하기" }));
    await waitFor(() => expect(requestPayment).toHaveBeenCalledTimes(1));
    const stored = JSON.parse(window.sessionStorage.getItem(CREDIT_RETURN_STORAGE_KEY) ?? "{}") as Record<string, { returnTo: string }>;
    expect(stored[ORDER_ID]?.returnTo).toBe("/solve/pencilcanvas");

    // 토스가 successUrl로 돌려보낸다(같은 앱 인스턴스 — 문제 입력 Provider가 이미 언마운트됐는지 확인한다).
    await act(async () => {
      await router.navigate(SUCCESS_URL);
    });
    const done = await screen.findByRole("dialog", { name: "크레딧을 충전했어요" });
    fireEvent.click(within(done).getByRole("button", { name: "문제 풀기로" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/solve/pencilcanvas"));

    // 새 입력: 필기 0획이라 "문제 인식하기"가 비활성, 결제 유도 팝업·사진 없음.
    expect(await screen.findByRole("button", { name: "문제 인식하기" })).toBeDisabled();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(container.querySelector("img[src^='blob:']")).toBeNull();
    expect(recognizeProblem).toHaveBeenCalledTimes(1);
  });

  it("(b) landscape solve 402 credits_exhausted → 12D(5크레딧·10크레딧) → Basic으로 시작하기 → /billing/subscribe", async () => {
    vi.mocked(credits.fetchCreditCheckoutPreview).mockResolvedValue(LOW_BALANCE);
    const { router } = await reachLandscapeSolve402(creditsExhausted());

    const dialog = await screen.findByRole("dialog", { name: EXHAUSTED_TITLE });
    expect(router.state.location.pathname).toBe("/solve/landscape");
    expect(dialog).toHaveAccessibleDescription("이미 푼 문제와 학습 기록은 계속 볼 수 있어요.");
    expect(within(dialog).getByText("남은 크레딧").nextElementSibling).toHaveTextContent("5크레딧");
    expect(within(dialog).getByText("문제 1개").nextElementSibling).toHaveTextContent("10크레딧");
    expect(within(dialog).getByRole("button", { name: "충전하기" })).toBeInTheDocument();
    expect(screen.queryByText("풀이를 만들지 못했습니다")).toBeNull();

    fireEvent.click(within(dialog).getByRole("button", { name: "Basic으로 시작하기" }));
    expect(await screen.findByRole("heading", { level: 3, name: "Basic 구독 신청" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/billing/subscribe");
  });

  it("(c) 크레딧 꺼짐(available:false) → 기존 BILL-2 그대로, 크레딧 문구 없음", async () => {
    vi.mocked(credits.fetchCreditCheckoutPreview).mockResolvedValue({ available: false });
    vi.mocked(recognizeProblem).mockRejectedValue(trialEnded());
    const { container } = renderApp(["/solve/pencilcanvas"]);
    await writeProblem(container);
    fireEvent.click(screen.getByRole("button", { name: "문제 인식하기" }));

    const dialog = await screen.findByRole("dialog", { name: "Basic 구독이 필요해요" });
    expect(dialog).toHaveAccessibleDescription("Basic으로 학습을 이어가세요.");
    expect(within(dialog).getByText("플랜").nextElementSibling).toHaveTextContent("Basic");
    expect(within(dialog).getByRole("button", { name: "월 27,000원으로 시작하기" })).toBeInTheDocument();
    expect(within(dialog).queryByText(/크레딧/)).toBeNull();
    expect(screen.queryByRole("dialog", { name: PLAN_CHOICE_TITLE })).toBeNull();
    expect(screen.queryByRole("button", { name: "충전하기" })).toBeNull();
  });

  it("(d) credits_exhausted + 크레딧 미리보기 available:false → 12D에 충전하기 없음(Basic만)", async () => {
    vi.mocked(credits.fetchCreditCheckoutPreview).mockResolvedValue({ available: false });
    await reachLandscapeSolve402(creditsExhausted());

    const dialog = await screen.findByRole("dialog", { name: EXHAUSTED_TITLE });
    expect(within(dialog).queryByRole("button", { name: "충전하기" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Basic으로 시작하기" })).toBeInTheDocument();
    expect(within(dialog).queryByText("남은 크레딧")).toBeNull();
    expect(dialog).toHaveAccessibleDescription("지금은 크레딧을 충전할 수 없어요. 이미 푼 문제와 학습 기록은 계속 볼 수 있어요.");
  });
});

describe("만 19세 미만 충전(레인 ④)", () => {
  const MINOR: CreditCheckoutPreviewOpen = {
    ...CREDIT_PREVIEW,
    ageDeclaration: "minor_under_19",
    blocker: "guardian_consent_required",
    minorPurchaseOpen: true,
    guardian: { status: "none", approvals: [] },
  };
  const PENDING = {
    status: "pending" as const,
    packId: "credit_30000",
    guardianNameMasked: "김*희",
    contactMasked: "ki***@example.com",
    relation: "mother" as const,
    requestedAt: "2026-12-30T01:12:00.000Z",
    expiresAt: "2027-01-06T01:12:00.000Z",
    approvals: [],
  };
  const APPROVED: CreditCheckoutPreviewOpen = {
    ...MINOR,
    blocker: null,
    guardian: {
      status: "approved",
      packId: "credit_30000",
      approvals: [
        { packId: "credit_30000", guardianNameMasked: "김*희", decidedAt: "2026-12-30T01:20:00.000Z", usableUntil: "2027-01-06T01:20:00.000Z" },
      ],
    },
  };

  function agreeAll() {
    fireEvent.click(screen.getByRole("checkbox", { name: "(필수) 충전 조건을 확인했습니다" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "(필수) 이용약관·환불정책에 동의합니다 (v1.2)" }));
  }

  it("충전권 선택 → 동의 요청 → 대기 → 보호자 동의 → 그 충전권으로 결제", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    vi.mocked(credits.fetchCreditCheckoutPreview).mockResolvedValue(MINOR);
    renderApp(["/billing/credits?returnTo=/settings"]);

    const ask = await screen.findByRole("button", { name: "보호자에게 동의 요청하기" });
    expect(ask).toBeDisabled();
    expect(ask).toHaveAccessibleDescription("충전권을 고르고 두 항목에 모두 동의하면 요청할 수 있어요");
    fireEvent.click(screen.getByRole("radio", { name: /^32문제/ }));
    agreeAll();
    fireEvent.click(ask);

    expect(await screen.findByRole("heading", { level: 3, name: "보호자 동의를 요청해 주세요" })).toBeInTheDocument();
    expect(screen.getByText(/충전 전에 보호자\(법정대리인\)의 동의가 필요해요/)).toBeInTheDocument();
    expect(credits.startCreditCheckout).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("보호자 이름"), { target: { value: "김보희" } });
    fireEvent.click(screen.getByRole("radio", { name: "모" }));
    fireEvent.change(screen.getByLabelText("보호자 이메일"), { target: { value: "kim@example.com" } });

    vi.mocked(credits.requestCreditGuardianConsent).mockResolvedValue({
      status: "pending",
      guardianNameMasked: "김*희",
      contactMasked: "ki***@example.com",
      expiresAt: PENDING.expiresAt,
      resendAvailableAt: null,
      relation: "mother",
      requestedAt: PENDING.requestedAt,
    });
    vi.mocked(credits.fetchCreditCheckoutPreview).mockResolvedValue({ ...MINOR, blocker: "guardian_pending", guardian: PENDING });
    vi.mocked(credits.fetchCreditGuardianCurrent).mockResolvedValue(PENDING);
    fireEvent.click(screen.getByRole("button", { name: "보호자에게 동의 요청 보내기" }));

    const dialog = await screen.findByRole("dialog", { name: "보호자 동의를 기다리고 있어요" });
    expect(dialog).toHaveAccessibleDescription(
      "보호자가 이메일의 링크에서 동의하면 바로 충전을 이어갈 수 있어요. 링크는 7일 동안 유효해요.",
    );
    expect(credits.requestCreditGuardianConsent).toHaveBeenCalledWith({
      packId: "credit_30000",
      guardianName: "김보희",
      relation: "mother",
      email: "kim@example.com",
    });
    expect(await within(dialog).findByText("김*희 (모)")).toBeInTheDocument();

    // 탭으로 돌아오면 다시 조회 → 동의 완료 → 결제 화면(동의한 충전권이 골라져 있다).
    vi.mocked(credits.fetchCreditGuardianCurrent).mockResolvedValue({ ...PENDING, status: "approved" });
    vi.mocked(credits.fetchCreditCheckoutPreview).mockResolvedValue(APPROVED);
    act(() => void document.dispatchEvent(new Event("visibilitychange")));

    const pay = await screen.findByRole("button", { name: "동의하고 결제하기" });
    expect(screen.getByRole("radio", { name: /^32문제/ })).toBeChecked();
    expect(screen.getByText("보호자 동의를 받았어요(김*희 · 12월 30일). 이번 충전 1건에만 쓸 수 있어요.")).toBeInTheDocument();
    expect(screen.queryByText("만 19세 미만이면 보호자 동의가 있어야 충전할 수 있어요.")).not.toBeInTheDocument();
    agreeAll();
    fireEvent.click(pay);
    await waitFor(() => expect(requestPayment).toHaveBeenCalledTimes(1));
  });

  it("동의한 충전권이 아니면 다시 동의 요청으로 바뀐다", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    vi.mocked(credits.fetchCreditCheckoutPreview).mockResolvedValue(APPROVED);
    renderApp(["/billing/credits?returnTo=/settings"]);
    expect(await screen.findByRole("button", { name: "동의하고 결제하기" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: /^55문제/ }));
    expect(screen.getByRole("button", { name: "보호자에게 동의 요청하기" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "동의하고 결제하기" })).not.toBeInTheDocument();
  });

  it("대기 중 '정보 수정' → '돌아가기'로 충전권을 다시 고를 수 있다", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    vi.mocked(credits.fetchCreditCheckoutPreview).mockResolvedValue({ ...MINOR, blocker: "guardian_pending", guardian: PENDING });
    vi.mocked(credits.fetchCreditGuardianCurrent).mockResolvedValue(PENDING);
    renderApp(["/billing/credits?returnTo=/settings"]);
    const dialog = await screen.findByRole("dialog", { name: "보호자 동의를 기다리고 있어요" });
    fireEvent.click(within(dialog).getByRole("button", { name: "정보 수정" }));
    fireEvent.click(await screen.findByRole("button", { name: "돌아가기" }));
    expect(await screen.findByRole("radiogroup", { name: "충전권 선택" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("거절된 요청은 이유를 알리고 다시 요청할 수 있다", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    vi.mocked(credits.fetchCreditCheckoutPreview).mockResolvedValue({ ...MINOR, guardian: { status: "declined", packId: "credit_30000", approvals: [] } });
    renderApp(["/billing/credits?returnTo=/settings"]);
    expect(await screen.findByText("보호자가 동의하지 않았어요. 필요하면 동의를 다시 요청할 수 있어요.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "보호자에게 동의 요청하기" })).toBeInTheDocument();
  });

  it("닫혀 있으면 안내만 — 충전권·동의 요청 버튼 없음, 연령 단계도 '지금은 결제할 수 없어요'", async () => {
    startWith(createFakeSession({ user_metadata: { grade: "H1" } }));
    vi.mocked(credits.fetchCreditCheckoutPreview).mockResolvedValue({ ...MINOR, blocker: "guardian_verification_unavailable", guardian: null, minorPurchaseOpen: false });
    const first = renderApp(["/billing/credits?returnTo=/settings"]);
    expect(await screen.findByText("만 19세 미만은 지금 충전할 수 없어요")).toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    first.unmount();

    vi.mocked(credits.fetchCreditCheckoutPreview).mockResolvedValue({ ...MINOR, ageDeclaration: null, blocker: "age_declaration_required", guardian: null, minorPurchaseOpen: false });
    const closed = renderApp(["/billing/credits?returnTo=/settings"]);
    expect(await screen.findByRole("radio", { name: /만 19세 미만이에요 지금은 결제할 수 없어요/ })).toBeInTheDocument();
    closed.unmount();

    vi.mocked(credits.fetchCreditCheckoutPreview).mockResolvedValue({ ...MINOR, ageDeclaration: null, blocker: "age_declaration_required", guardian: null });
    renderApp(["/billing/credits?returnTo=/settings"]);
    expect(await screen.findByRole("radio", { name: /만 19세 미만이에요 보호자 동의 후 충전할 수 있어요/ })).toBeInTheDocument();
  });
});
