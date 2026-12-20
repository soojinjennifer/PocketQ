import type { AuthChangeEvent, Session } from "@supabase/supabase-js";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import type {
  BillingStatusResponse,
  BillingSubscriptionResponse,
  CheckoutPreviewOpen,
  PaymentItem,
} from "shared-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "../features/auth/AuthProvider";
import { supabase } from "../shared/lib/supabase/client";
import { createFakeSession, type AuthStateListener } from "../test/supabaseTestUtils";
import { routeConfig } from "./routes";

/**
 * 결제 Phase 3A 웹 통합 테스트(Apple 구독자 표시 W1–W6) — 3-1 통합 테스트와 같은 틀(메모리 라우터 + 실제 `routeConfig` + `AuthProvider`,
 * API 모듈만 mock). 아래는 3-1 원문 설명:
 *
 * 결제 Phase 3-1 웹 통합 테스트 — 메모리 라우터 + 실제 `routeConfig` + `AuthProvider`를 통과시키고 API 모듈만 mock한다.
 * 상태 초기화 + 이동이 결합된 동작(카드 변경 복귀 → 구독 관리 모달, 모달 닫기 시 history state 비우기, 리다이렉트)은
 * 실제 라우터에서 확인한다.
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
  fetchCheckoutPreview: vi.fn(() => Promise.resolve({ available: false })),
  postAgeDeclaration: vi.fn(),
  requestGuardianConsent: vi.fn(),
  fetchGuardianConsentCurrent: vi.fn(),
  startCheckout: vi.fn(),
  confirmCheckout: vi.fn(),
  retryCheckout: vi.fn(),
}));

vi.mock("../shared/api/billingManage", () => ({
  fetchBillingSubscription: vi.fn(),
  cancelSubscription: vi.fn(),
  undoCancelSubscription: vi.fn(),
  fetchPaymentHistory: vi.fn(),
  startCardChange: vi.fn(),
  confirmCardChange: vi.fn(),
}));

const requestBillingAuth = vi.fn<() => Promise<void>>();
vi.mock("../features/billing/tossSdk", () => ({
  TOSS_SDK_URL: "https://js.tosspayments.com/v2/standard",
  loadTossPayments: vi.fn(() => Promise.resolve({ payment: () => ({ requestBillingAuth }) })),
}));

const { fetchBillingStatus } = await import("../shared/api/billingStatus");
const checkout = await import("../shared/api/billingCheckout");
const manageApi = await import("../shared/api/billingManage");

const PAYMENT: PaymentItem = {
  id: "ord-1",
  provider: "toss",
  kind: "initial",
  paidAt: "2026-12-30T03:00:00.000Z",
  paidDate: "2026-12-30",
  periodStart: "2026-12-30T03:00:00.000Z",
  periodEnd: "2027-01-29T15:00:00.000Z",
  periodStartDate: "2026-12-30",
  periodLastDay: "2027-01-29",
  amount: 27000,
  status: "paid",
  statusLabel: "완료",
  receiptUrl: "https://receipt.example.test/ord-1",
  receiptNote: null,
};

const NO_ACTIONS = { cancel: false, undoCancel: false, changeCard: false, retry: false, manageInAppStore: false };

function subscriptionOf(overrides: Partial<BillingSubscriptionResponse>): BillingSubscriptionResponse {
  return {
    provider: "toss",
    status: "active",
    planName: "Basic",
    amount: 27000,
    currentPeriodEnd: "2027-01-29T15:00:00.000Z",
    currentPeriodLastDay: "2027-01-29",
    nextBillingDate: "2027-01-30",
    usableUntilDate: null,
    cancelScheduled: false,
    canUndoCancel: false,
    card: { company: "신한", numberMasked: "****1234" },
    cardStatus: "active",
    pastDue: null,
    guardian: null,
    actions: { ...NO_ACTIONS, cancel: true, changeCard: true },
    notice: null,
    recentPayments: [PAYMENT],
    ...overrides,
  };
}

const ACTIVE = subscriptionOf({});

function statusOf(overrides: Partial<BillingStatusResponse>): BillingStatusResponse {
  return {
    entitlement: "basic_active",
    canUseAi: true,
    freeAccessEndAt: null,
    trialEndsAt: null,
    openPromoEndAt: "2026-12-29T15:00:00.000Z",
    notice: null,
    subscription: { provider: "toss", status: "active", currentPeriodEnd: "2027-01-29T15:00:00.000Z" },
    serverNow: "2026-12-30T03:00:00.000Z",
    checkoutAvailable: true,
    ...overrides,
  };
}

let authListeners: AuthStateListener[] = [];

function emitAuthChange(event: AuthChangeEvent, session: Session | null) {
  authListeners.forEach((listener) => {
    void listener(event, session);
  });
}

function signedIn() {
  vi.mocked(supabase.auth.getSession).mockResolvedValue({
    data: { session: createFakeSession({ user_metadata: { grade: "H1" } }) },
    error: null,
  });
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

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(manageApi.fetchBillingSubscription).mockReset();
  vi.mocked(manageApi.confirmCardChange).mockReset();
  vi.mocked(manageApi.fetchPaymentHistory).mockReset();
  vi.mocked(checkout.retryCheckout).mockReset();
  vi.mocked(checkout.fetchCheckoutPreview).mockReset();
  vi.mocked(checkout.fetchCheckoutPreview).mockResolvedValue({ available: false });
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
  vi.mocked(fetchBillingStatus).mockResolvedValue(statusOf({}));
  vi.mocked(manageApi.startCardChange).mockResolvedValue({
    changeId: "chg-1",
    customerKey: "cust-1",
    clientKey: "test_ck_x",
    successUrl: "https://app.test/billing/card/success?changeId=chg-1",
    failUrl: "https://app.test/billing/card/fail?changeId=chg-1",
  });
  signedIn();
});

afterEach(() => {
  vi.useRealTimers();
});

const APPLE_PAYMENT: PaymentItem = {
  ...PAYMENT,
  id: "apple-1",
  provider: "apple",
  kind: "apple",
  receiptUrl: null,
  receiptNote: "Apple 구매 내역에서 확인할 수 있어요",
};

const APPLE_BASE: Partial<BillingSubscriptionResponse> = {
  provider: "apple",
  card: null,
  cardStatus: null,
  actions: { ...NO_ACTIONS, manageInAppStore: true },
  recentPayments: [APPLE_PAYMENT],
};

const APPLE_ACTIVE = subscriptionOf({ ...APPLE_BASE, notice: "App Store에서 결제한 구독이에요." });
const APPLE_CANCEL_SCHEDULED = subscriptionOf({
  ...APPLE_BASE,
  status: "cancel_scheduled",
  nextBillingDate: null,
  usableUntilDate: "2027-01-30",
  currentPeriodEnd: "2027-01-30T05:05:00.000Z",
  cancelScheduled: true,
});
const APPLE_PAST_DUE = subscriptionOf({
  ...APPLE_BASE,
  status: "past_due",
  nextBillingDate: null,
  notice: "App Store에서 결제 수단을 확인하거나 구독을 해지해 주세요.",
});
const TOSS_TEXT = [/카드 변경/, /결제 다시 시도/, /구독 해지/, /구독 계속하기/, /App Store에서 구독 관리/];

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
  refundPolicyUrl: null,
  freeAccessNotice: { willForfeit: false, freeAccessEndAt: null, message: null },
  retry: null,
  otherProvider: null,
};

function appleStatus(status: "active" | "cancel_scheduled" | "past_due" | "expired"): BillingStatusResponse {
  return statusOf({
    entitlement: status === "active" || status === "cancel_scheduled" ? "basic_active" : "expired",
    subscription: { provider: "apple", status, currentPeriodEnd: "2027-01-29T15:00:00.000Z" },
  });
}

async function planCard() {
  return screen.findByRole("region", { name: "현재 플랜" });
}

function expectNoTossButtons() {
  for (const name of TOSS_TEXT) {
    expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
  }
}

describe("결제 3A — 구독 관리 Apple 하위 상태(/billing/manage, W1·W2)", () => {
  it("apple_active(8D): 행·안내 3문단·영수증 안내, 다음 갱신 예정은 서버 nextBillingDate, 버튼 없음", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(
      // currentPeriodEnd(KST 1/30)와 다른 날짜를 줘서 서버 nextBillingDate를 쓰는지 확인한다.
      subscriptionOf({ ...APPLE_BASE, nextBillingDate: "2027-02-01" }),
    );
    renderApp(["/billing/manage"]);
    const plan = await planCard();
    expect(within(plan).getByText("Basic · App Store 결제", { selector: "dd" })).toBeInTheDocument();
    expect(within(plan).getByText("2월 1일", { selector: "dd" })).toBeInTheDocument();
    expect(within(plan).getByText("App Store 결제", { selector: "dd" })).toBeInTheDocument();
    expect(plan).toHaveTextContent("결제 수단은 App Store에서 바꿀 수 있어요.");
    expect(plan).toHaveTextContent("웹에서는 iPad 설정 > Apple 계정 > 구독에서 관리할 수 있어요.");
    expect(within(plan).queryByRole("button")).not.toBeInTheDocument();
    expectNoTossButtons();
    expect(screen.getByText("영수증은 Apple 구매 내역에서 확인할 수 있어요.")).toBeInTheDocument();
  });

  it("apple_cancel_scheduled: '(해지 예약) · App Store 결제'·'1월 30일 14:05까지 이용 가능', 다음 갱신 예정 없음, 버튼 없음", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(APPLE_CANCEL_SCHEDULED);
    renderApp(["/billing/manage"]);
    const plan = await planCard();
    expect(within(plan).getByText("Basic(해지 예약) · App Store 결제", { selector: "dd" })).toBeInTheDocument();
    expect(within(plan).getByText("1월 30일 14:05까지 이용 가능", { selector: "dd" })).toBeInTheDocument();
    expect(within(plan).queryByText("다음 갱신 예정")).not.toBeInTheDocument();
    expect(plan).toHaveTextContent("환불은 Apple에 요청할 수 있어요.");
    expect(within(plan).queryByRole("button")).not.toBeInTheDocument();
    expectNoTossButtons();
    expect(screen.getByText("영수증은 Apple 구매 내역에서 확인할 수 있어요.")).toBeInTheDocument();
  });

  it("apple_cancel_scheduled 기간 끝이 KST 00:00 정각이면 '1월 29일 자정까지 이용 가능'(DA7-1, M-1)", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(
      subscriptionOf({ ...APPLE_CANCEL_SCHEDULED, currentPeriodEnd: "2027-01-29T15:00:00.000Z" }),
    );
    renderApp(["/billing/manage"]);
    const plan = await planCard();
    expect(within(plan).getByText("1월 29일 자정까지 이용 가능", { selector: "dd" })).toBeInTheDocument();
    expect(plan).not.toHaveTextContent("00:00");
  });

  it("apple_past_due: 서버 문구 + iPad 설정 경로, 토스 카드 문구·버튼 없음(서버 actions가 잘못 와도)", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(
      subscriptionOf({ ...APPLE_PAST_DUE, actions: { cancel: true, undoCancel: true, changeCard: true, retry: true, manageInAppStore: true } }),
    );
    renderApp(["/billing/manage"]);
    const plan = await planCard();
    expect(within(plan).getByText("Basic · App Store 결제", { selector: "dd" })).toBeInTheDocument();
    expect(plan).toHaveTextContent("App Store에서 결제 수단을 확인하거나 구독을 해지해 주세요.");
    expect(plan).toHaveTextContent("웹에서는 iPad 설정 > Apple 계정 > 구독에서 관리할 수 있어요.");
    expect(plan).not.toHaveTextContent("카드를 확인해 주세요");
    expect(within(plan).queryByRole("button")).not.toBeInTheDocument();
    expectNoTossButtons();
  });

  it("apple_past_due 서버 문구가 없으면 L1 :526 대체 문구", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(subscriptionOf({ ...APPLE_PAST_DUE, notice: null }));
    renderApp(["/billing/manage"]);
    expect(await planCard()).toHaveTextContent("App Store에서 결제 수단을 확인하거나 구독을 해지해 주세요.");
  });

  it.each(["expired", "refunded"] as const)(
    "apple_ended(%s): '이용 종료' + '구독 다시 시작하기' → /billing/subscribe(실제 라우터)",
    async (status) => {
      vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(
        subscriptionOf({ ...APPLE_BASE, status, nextBillingDate: null, actions: NO_ACTIONS }),
      );
      vi.mocked(checkout.fetchCheckoutPreview).mockResolvedValue(OPEN_PREVIEW);
      const router = renderApp(["/billing/manage"]);
      const plan = await planCard();
      expect(within(plan).getByText("이용 종료", { selector: "dd" })).toBeInTheDocument();
      expect(within(plan).queryByText("결제 수단")).not.toBeInTheDocument();
      expect(plan).not.toHaveTextContent("카드를 확인해 주세요");
      expect(within(plan).getAllByRole("button").map((b) => b.textContent)).toEqual(["구독 다시 시작하기"]);
      expect(screen.getByText("영수증은 Apple 구매 내역에서 확인할 수 있어요.")).toBeInTheDocument();
      fireEvent.click(within(plan).getByRole("button", { name: "구독 다시 시작하기" }));
      await waitFor(() => expect(router.state.location.pathname).toBe("/billing/subscribe"));
    },
  );

  it("apple_ended 결제 실패 만료(noticeCode apple_payment_failed, 2026-11-29): 서버 문구 + iPad 설정 경로 + '구독 다시 시작하기'", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(
      subscriptionOf({
        ...APPLE_BASE,
        status: "expired",
        nextBillingDate: null,
        actions: NO_ACTIONS,
        notice: "App Store 결제가 완료되지 않아 Basic 이용이 멈췄어요. 결제 수단을 확인해 주세요.",
        noticeCode: "apple_payment_failed",
      }),
    );
    renderApp(["/billing/manage"]);
    const plan = await planCard();
    expect(within(plan).getByText("이용 종료", { selector: "dd" })).toBeInTheDocument();
    expect(plan).toHaveTextContent("App Store 결제가 완료되지 않아 Basic 이용이 멈췄어요. 결제 수단을 확인해 주세요.");
    expect(plan).toHaveTextContent("웹에서는 iPad 설정 > Apple 계정 > 구독에서 관리할 수 있어요.");
    expect(plan).not.toHaveTextContent("카드를 확인해 주세요");
    expect(within(plan).getAllByRole("button").map((b) => b.textContent)).toEqual(["구독 다시 시작하기"]);
  });

  it("버튼 없는 Apple 화면에서 모달(router state)을 닫으면 초점은 플랜 카드 제목(tabIndex=-1)", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(APPLE_ACTIVE);
    const router = createMemoryRouter(routeConfig, {
      initialEntries: [{ pathname: "/billing/manage", state: { cardChange: "succeeded" } }],
    });
    render(
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>,
    );
    const dialog = await screen.findByRole("dialog", { name: "결제 카드가 변경되었어요" });
    fireEvent.click(within(dialog).getByRole("button", { name: "확인" }));
    const title = screen.getByRole("heading", { level: 3, name: "현재 플랜" });
    await waitFor(() => expect(title).toHaveFocus());
    expect(document.body).not.toHaveFocus();
  });
});

describe("결제 3A — 미성년 Apple 구독자 보호자 동의 안내(W4)", () => {
  it("동의 없음: 보호자 안내 상자(알림 아님) + '보호자 동의 요청하기' → /billing/subscribe 보호자 입력(5A)", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(
      subscriptionOf({
        ...APPLE_BASE,
        actions: { ...NO_ACTIONS, manageInAppStore: true, requestGuardian: true },
        guardian: { status: "none", decidedAt: null, nameMasked: null },
      }),
    );
    vi.mocked(checkout.fetchCheckoutPreview).mockResolvedValue({
      ...OPEN_PREVIEW,
      ageDeclaration: "minor_under_19",
      blocker: "guardian_consent_required",
      otherProvider: { provider: "apple", status: "active" },
    });
    const router = renderApp(["/billing/manage"]);
    const plan = await planCard();
    const message = within(plan).getByText("보호자 동의가 필요해요. 보호자에게 동의를 요청해 주세요.");
    expect(message.closest("[role=alert],[aria-live]")).toBeNull();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    // 보호자 안내가 Apple 상시 안내보다 먼저(DOM 순서).
    const text = plan.textContent ?? "";
    expect(text.indexOf("보호자 동의가 필요해요")).toBeLessThan(text.indexOf("결제 수단은 App Store에서 바꿀 수 있어요."));
    expect(within(plan).getByText("요청 전", { selector: "dd" })).toBeInTheDocument();
    expectNoTossButtons();

    fireEvent.click(within(plan).getByRole("button", { name: "보호자 동의 요청하기" }));
    expect(await screen.findByRole("heading", { level: 3, name: "보호자 동의를 요청해 주세요" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "보호자 동의" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/billing/subscribe");
  });

  it("대기 중(pending): 'L1 기다리고 있어요' 문구 + 요청 버튼 → 5B 대기 화면", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(
      subscriptionOf({
        ...APPLE_PAST_DUE,
        actions: { ...NO_ACTIONS, manageInAppStore: true, requestGuardian: true },
        guardian: { status: "pending", decidedAt: null, nameMasked: "김*희" },
      }),
    );
    vi.mocked(checkout.fetchCheckoutPreview).mockResolvedValue({
      ...OPEN_PREVIEW,
      ageDeclaration: "minor_under_19",
      blocker: "guardian_pending",
      otherProvider: { provider: "apple", status: "past_due" },
    });
    renderApp(["/billing/manage"]);
    const plan = await planCard();
    expect(within(plan).getByText("보호자 동의를 기다리고 있어요.")).toBeInTheDocument();
    // past_due 안내도 그대로 함께.
    expect(plan).toHaveTextContent("App Store에서 결제 수단을 확인하거나 구독을 해지해 주세요.");
    fireEvent.click(within(plan).getByRole("button", { name: "보호자 동의 요청하기" }));
    expect(await screen.findByRole("dialog", { name: "보호자 동의를 기다리고 있어요" })).toBeInTheDocument();
  });

  it("보호자 본인확인 절차 전(actions.requestGuardian false): 요청 불가 안내, '보호자 동의 요청하기' 없음", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(
      subscriptionOf({
        ...APPLE_BASE,
        actions: { ...NO_ACTIONS, manageInAppStore: true, requestGuardian: false },
        guardian: { status: "none", decidedAt: null, nameMasked: null },
      }),
    );
    renderApp(["/billing/manage"]);
    const plan = await planCard();
    expect(plan).toHaveTextContent("보호자 동의가 필요해요. 보호자 본인확인 절차가 준비되면 동의를 요청할 수 있어요.");
    expect(within(plan).queryByRole("button", { name: "보호자 동의 요청하기" })).not.toBeInTheDocument();
  });

  it("철회(revoked): 해지 방법 안내만, 버튼 없음", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(
      subscriptionOf({ ...APPLE_CANCEL_SCHEDULED, guardian: { status: "revoked", decidedAt: null, nameMasked: null } }),
    );
    renderApp(["/billing/manage"]);
    const plan = await planCard();
    expect(plan).toHaveTextContent("보호자가 동의를 철회했어요. 구독 해지는 iPad 설정 > Apple 계정 > 구독에서 할 수 있어요.");
    expect(within(plan).queryByRole("button")).not.toBeInTheDocument();
  });

  it("승인(approved)이면 보호자 안내·요청 버튼 없음(행만)", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(
      subscriptionOf({ ...APPLE_BASE, guardian: { status: "approved", decidedAt: "2026-12-30T01:00:00.000Z", nameMasked: "김*희" } }),
    );
    renderApp(["/billing/manage"]);
    const plan = await planCard();
    expect(within(plan).getByText("완료 · 김*희 · 12월 30일", { selector: "dd" })).toBeInTheDocument();
    expect(within(plan).queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("결제 3A — 구독 신청 화면 다른 결제사 안내(9A `491:553`, W5)", () => {
  it("Apple active: '이용 중이에요' + NoticeBox Figma 문구, 신청 UI 없음, '마이페이지로' 유지", async () => {
    vi.mocked(checkout.fetchCheckoutPreview).mockResolvedValue({
      ...OPEN_PREVIEW,
      blocker: "other_provider",
      otherProvider: { provider: "apple", status: "active" },
    });
    renderApp(["/billing/subscribe"]);
    const title = await screen.findByRole("heading", { level: 1, name: "App Store에서 결제한 구독이 이용 중이에요" });
    const card = screen.getByRole("region", { name: "App Store에서 결제한 구독이 이용 중이에요" });
    expect(card).toContainElement(title);
    expect(within(card).getByText("구독 관리는 iPad 설정 > Apple 계정 > 구독에서 할 수 있어요.")).toBeInTheDocument();
    expect(card).not.toHaveTextContent("구독 관리와 해지는");
    expect(within(card).getAllByRole("button").map((b) => b.textContent)).toEqual(["마이페이지로"]);
  });

  it("Apple past_due: '구독이 있어요' + L1 :526 문구 + 경로", async () => {
    vi.mocked(checkout.fetchCheckoutPreview).mockResolvedValue({
      ...OPEN_PREVIEW,
      blocker: "other_provider",
      otherProvider: { provider: "apple", status: "past_due" },
    });
    renderApp(["/billing/subscribe"]);
    expect(await screen.findByRole("heading", { level: 1, name: "App Store에서 결제한 구독이 있어요" })).toBeInTheDocument();
    expect(screen.queryByText("App Store에서 결제한 구독이 이용 중이에요")).not.toBeInTheDocument();
    expect(screen.getByText("App Store에서 결제 수단을 확인하거나 구독을 해지해 주세요.")).toBeInTheDocument();
    expect(screen.getByText("구독 관리는 iPad 설정 > Apple 계정 > 구독에서 할 수 있어요.")).toBeInTheDocument();
  });

  it("otherProvider 필드가 null(구 서버)이면 active 문구", async () => {
    vi.mocked(checkout.fetchCheckoutPreview).mockResolvedValue({ ...OPEN_PREVIEW, blocker: "other_provider" });
    renderApp(["/billing/subscribe"]);
    expect(await screen.findByRole("heading", { level: 1, name: "App Store에서 결제한 구독이 이용 중이에요" })).toBeInTheDocument();
  });
});

const TOSS_RECEIPT_FOOTNOTE = "영수증(청구서)은 토스페이먼츠 영수증 페이지로 열려요.";
const APPLE_RECEIPT_FOOTNOTE_TEXT = "영수증은 Apple 구매 내역에서 확인할 수 있어요.";

describe("결제 3A — 결제 내역·청구서 Apple 안내(BILL-11, W6)", () => {
  it("토스·Apple 섞임: 토스 안내 아래 Apple 구매 내역 안내 한 줄(두 줄 모두), 영수증·금액 칸 규칙 유지", async () => {
    vi.mocked(manageApi.fetchPaymentHistory).mockResolvedValue({
      items: [{ ...APPLE_PAYMENT, amount: null }, { ...APPLE_PAYMENT, id: "apple-2", status: "refunded", statusLabel: "환불" }, PAYMENT],
      nextCursor: null,
    });
    renderApp(["/billing/payments"]);
    const table = await screen.findByRole("table", { name: "결제 내역·청구서" });
    expect(within(table).getByText("환불")).toBeInTheDocument();
    expect(within(table).getAllByText("완료").length).toBeGreaterThanOrEqual(1);
    const toss = screen.getByText(TOSS_RECEIPT_FOOTNOTE);
    const apple = screen.getByText(APPLE_RECEIPT_FOOTNOTE_TEXT);
    expect(toss.compareDocumentPosition(apple) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("Apple 행만: Apple 구매 내역 안내만, 토스 영수증 안내 없음", async () => {
    vi.mocked(manageApi.fetchPaymentHistory).mockResolvedValue({
      items: [APPLE_PAYMENT, { ...APPLE_PAYMENT, id: "apple-2", status: "refunded", statusLabel: "환불" }],
      nextCursor: null,
    });
    renderApp(["/billing/payments"]);
    await screen.findByRole("table", { name: "결제 내역·청구서" });
    expect(screen.getByText(APPLE_RECEIPT_FOOTNOTE_TEXT)).toBeInTheDocument();
    expect(screen.queryByText(TOSS_RECEIPT_FOOTNOTE)).not.toBeInTheDocument();
    expect(screen.queryByText(/토스페이먼츠/)).not.toBeInTheDocument();
  });

  it("토스 행만: 토스 영수증 안내만, Apple 안내 없음(회귀)", async () => {
    vi.mocked(manageApi.fetchPaymentHistory).mockResolvedValue({ items: [PAYMENT], nextCursor: null });
    renderApp(["/billing/payments"]);
    await screen.findByRole("table", { name: "결제 내역·청구서" });
    expect(screen.getByText(TOSS_RECEIPT_FOOTNOTE)).toBeInTheDocument();
    expect(screen.queryByText(APPLE_RECEIPT_FOOTNOTE_TEXT)).not.toBeInTheDocument();
  });
});

describe("결제 3A — 설정 10E(`507:3667`, W3)", () => {
  it("apple_active: 요약 'Basic · App Store 결제'·'다음 갱신 예정 1월 30일', '구독 신청 및 관리 Basic', 결제 내역, 카드 변경 행 없음", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(subscriptionOf({ ...APPLE_BASE, actions: { ...NO_ACTIONS, changeCard: true } }));
    vi.mocked(fetchBillingStatus).mockResolvedValue(appleStatus("active"));
    renderApp(["/settings"]);
    expect(await screen.findByText("다음 갱신 예정 1월 30일")).toBeInTheDocument();
    expect(screen.getByText("Basic · App Store 결제")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "구독 신청 및 관리 Basic" })).toHaveAttribute("href", "/billing/manage");
    // Apple은 결제 내역·청구서 값(다음 결제일)을 보이지 않는다 — 이름에 값이 붙지 않는다(오너 2026-12-09 결정은 토스 10C만).
    expect(screen.getByRole("link", { name: "결제 내역·청구서" })).toHaveAttribute("href", "/billing/payments");
    expect(screen.queryByRole("button", { name: /결제 카드 변경/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/결제 카드 변경/)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /해지 취소/ })).not.toBeInTheDocument();
  });

  it("apple_cancel_scheduled: '(해지 예약) · App Store 결제'·'1월 30일 14:05까지 이용 가능', '구독 관리', 해지 취소·카드 변경 없음", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(subscriptionOf({ ...APPLE_CANCEL_SCHEDULED, canUndoCancel: true }));
    vi.mocked(fetchBillingStatus).mockResolvedValue(appleStatus("cancel_scheduled"));
    const router = renderApp(["/settings"]);
    expect(await screen.findByText("1월 30일 14:05까지 이용 가능")).toBeInTheDocument();
    expect(screen.getByText("Basic(해지 예약) · App Store 결제")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /해지 취소/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/결제 카드 변경/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "구독 관리" }));
    expect(await screen.findByText("Basic(해지 예약) · App Store 결제", { selector: "dd" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/billing/manage");
  });

  it("apple_cancel_scheduled 자정 끝: 설정 요약도 '1월 29일 자정까지 이용 가능'(DA7-1)", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(
      subscriptionOf({ ...APPLE_CANCEL_SCHEDULED, currentPeriodEnd: "2027-01-29T15:00:00.000Z" }),
    );
    vi.mocked(fetchBillingStatus).mockResolvedValue(appleStatus("cancel_scheduled"));
    renderApp(["/settings"]);
    expect(await screen.findByText("1월 29일 자정까지 이용 가능")).toBeInTheDocument();
  });

  it("apple_past_due: 서버 문구 요약, 카드 변경 행 없음", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(APPLE_PAST_DUE);
    vi.mocked(fetchBillingStatus).mockResolvedValue(appleStatus("past_due"));
    renderApp(["/settings"]);
    expect(await screen.findByText("App Store에서 결제 수단을 확인하거나 구독을 해지해 주세요.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "구독 신청 및 관리 Basic" })).toBeInTheDocument();
    expect(screen.queryByText(/결제 카드 변경/)).not.toBeInTheDocument();
  });

  it("apple_ended: 2단계 표시 + 결제 내역 행, 카드 변경 없음", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(
      subscriptionOf({ ...APPLE_BASE, status: "expired", nextBillingDate: null, actions: NO_ACTIONS }),
    );
    vi.mocked(fetchBillingStatus).mockResolvedValue(appleStatus("expired"));
    renderApp(["/settings"]);
    expect(await screen.findByRole("link", { name: "결제 내역·청구서" })).toBeInTheDocument();
    expect(screen.queryByText("Basic · App Store 결제")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /구독 관리/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/결제 카드 변경/)).not.toBeInTheDocument();
  });
});

describe("결제 3A — 토스 상태 회귀", () => {
  it("토스 active 8A: 다음 결제일·등록 카드·카드 변경·구독 해지, Apple 안내·보호자 안내 없음", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(
      subscriptionOf({ guardian: { status: "none", decidedAt: null, nameMasked: null } }),
    );
    renderApp(["/billing/manage"]);
    const plan = await planCard();
    expect(within(plan).getByText("2027년 1월 30일", { selector: "dd" })).toBeInTheDocument();
    expect(within(plan).getAllByRole("button").map((b) => b.textContent)).toEqual(["카드 변경", "구독 해지"]);
    expect(plan).not.toHaveTextContent("App Store");
    expect(plan).not.toHaveTextContent("보호자 동의가 필요해요");
    expect(screen.queryByText("영수증은 Apple 구매 내역에서 확인할 수 있어요.")).not.toBeInTheDocument();
  });

  it("토스 past_due: L1 카드 문구 + 카드 변경 후 결제하기·결제 다시 시도·구독 해지", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(
      subscriptionOf({ status: "past_due", nextBillingDate: null, actions: { ...NO_ACTIONS, cancel: true, changeCard: true, retry: true } }),
    );
    renderApp(["/billing/manage"]);
    const plan = await planCard();
    expect(plan).toHaveTextContent("카드를 확인해 주세요.");
    expect(within(plan).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "카드 변경 후 결제하기",
      "결제 다시 시도",
      "구독 해지",
    ]);
  });

  it("토스 만료: '구독 다시 시작하기'(Apple과 같은 문구, past_due의 '카드 변경 후 결제하기'가 아님)", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(subscriptionOf({ status: "expired", actions: NO_ACTIONS }));
    renderApp(["/billing/manage"]);
    const plan = await planCard();
    expect(within(plan).getAllByRole("button").map((b) => b.textContent)).toEqual(["구독 다시 시작하기"]);
  });

  it("10C 토스 설정 행은 그대로(카드 변경 행 있음)", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE);
    renderApp(["/settings"]);
    expect(await screen.findByRole("button", { name: "결제 카드 변경 신한 ****1234" })).toBeInTheDocument();
    expect(screen.getByText("다음 결제일 2027년 1월 30일")).toBeInTheDocument();
  });
});
