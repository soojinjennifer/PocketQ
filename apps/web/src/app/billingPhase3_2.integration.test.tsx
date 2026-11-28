import type { AuthChangeEvent, Session } from "@supabase/supabase-js";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import type {
  BillingStatusResponse,
  BillingSubscriptionResponse,
  PaymentItem,
} from "shared-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "../features/auth/AuthProvider";
import { supabase } from "../shared/lib/supabase/client";
import { createFakeSession, type AuthStateListener } from "../test/supabaseTestUtils";
import { routeConfig } from "./routes";

/**
 * 결제 Phase 3-2 웹 통합 테스트(W1 카드 삭제 안내, D-3 장시간 대기 라벨) — 3-1 통합 테스트와 같이 메모리 라우터 + 실제
 * `routeConfig` + `AuthProvider`를 통과시키고 API 모듈만 mock한다.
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

const FAILED_PAYMENT: PaymentItem = {
  ...PAYMENT,
  id: "ord-2",
  kind: "renewal",
  paidDate: "2027-01-30",
  periodStartDate: "2027-01-30",
  periodLastDay: "2027-02-28",
  status: "failed",
  statusLabel: "실패",
  receiptUrl: null,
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
const CANCEL_SCHEDULED = subscriptionOf({
  status: "cancel_scheduled",
  nextBillingDate: null,
  usableUntilDate: "2027-01-29",
  cancelScheduled: true,
  canUndoCancel: true,
  actions: { ...NO_ACTIONS, undoCancel: true, changeCard: true },
  notice: "1월 29일까지 이용할 수 있어요.",
});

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

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(manageApi.fetchBillingSubscription).mockReset();
  vi.mocked(manageApi.confirmCardChange).mockReset();
  vi.mocked(manageApi.fetchPaymentHistory).mockReset();
  vi.mocked(checkout.retryCheckout).mockReset();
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

const CARD_SUCCESS_URL = "/billing/card/success?changeId=chg-1&authKey=auth-xyz&customerKey=cust-1";

const DELETED = { cardStatus: "deleted" as const, noticeCode: "card_deleted" as const };
const ACTIVE_DELETED = subscriptionOf(DELETED);
const CANCEL_SCHEDULED_DELETED: BillingSubscriptionResponse = { ...CANCEL_SCHEDULED, ...DELETED };
const PAST_DUE = subscriptionOf({
  status: "past_due",
  nextBillingDate: null,
  usableUntilDate: "2027-01-29",
  actions: { ...NO_ACTIONS, cancel: true, changeCard: true, retry: true },
  notice: "결제가 완료되지 않았어요. 카드를 확인하거나 변경해 주세요. 1월 29일까지 이용할 수 있어요.",
  recentPayments: [FAILED_PAYMENT],
});
const APPLE_ACTIVE = subscriptionOf({
  provider: "apple",
  card: null,
  cardStatus: null,
  actions: { ...NO_ACTIONS, manageInAppStore: true },
  recentPayments: [],
});

const ACTIVE_NOTICE = "등록한 카드를 더 이상 쓸 수 없어요. 다음 결제일 전에 카드를 변경해 주세요.";
const SCHEDULED_NOTICE = "등록한 카드를 더 이상 쓸 수 없어요. 구독을 계속하려면 먼저 카드를 변경해 주세요.";

/** 안내 문단이 정적(알림·자동 초점 없음)인지. */
function expectStaticNotice(text: string) {
  const paragraph = screen.getByText(text);
  expect(paragraph.closest('[role="alert"]')).toBeNull();
  expect(paragraph.closest("[aria-live]")).toBeNull();
  expect(paragraph.closest('[role="status"]')).toBeNull();
  expect(document.activeElement === paragraph || paragraph.contains(document.activeElement)).toBe(false);
}

describe("결제 Phase 3-2 — 카드 삭제 안내(W1), 구독 관리", () => {
  it("toss_active + 카드 삭제: 안내 상자(행 아래·버튼 위) + '카드 변경'·'구독 해지', 등록 카드 행 없음", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE_DELETED);
    renderApp(["/billing/manage"]);

    const plan = await screen.findByRole("region", { name: "현재 플랜" });
    expect(within(plan).getByText(ACTIVE_NOTICE)).toBeInTheDocument();
    expectStaticNotice(ACTIVE_NOTICE);
    expect(within(plan).queryByText("등록 카드")).not.toBeInTheDocument();
    expect(within(plan).getByText("2027년 1월 30일", { selector: "dd" })).toBeInTheDocument();
    expect(within(plan).getAllByRole("button").map((b) => b.textContent)).toEqual(["카드 변경", "구독 해지"]);

    // DOM 순서: 행(dl) → 안내 → 버튼.
    const notice = within(plan).getByText(ACTIVE_NOTICE);
    const rows = plan.querySelector("dl");
    const changeCard = within(plan).getByRole("button", { name: "카드 변경" });
    expect(rows && rows.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(notice.compareDocumentPosition(changeCard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("toss_cancel_scheduled + 카드 삭제(B2): 해지 예약 안내가 서버 해지 문구를 대신, '카드 변경'·'구독 계속하기' → 카드 변경 흐름 시작", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(CANCEL_SCHEDULED_DELETED);
    renderApp(["/billing/manage"]);

    const plan = await screen.findByRole("region", { name: "현재 플랜" });
    expect(within(plan).getByText(SCHEDULED_NOTICE)).toBeInTheDocument();
    expectStaticNotice(SCHEDULED_NOTICE);
    expect(plan).not.toHaveTextContent("1월 29일까지 이용할 수 있어요.");
    expect(within(plan).queryByText(ACTIVE_NOTICE)).not.toBeInTheDocument();
    expect(within(plan).getByText("Basic(해지 예약)", { selector: "dd" })).toBeInTheDocument();
    expect(within(plan).getAllByRole("button").map((b) => b.textContent)).toEqual(["카드 변경", "구독 계속하기"]);

    const changeCard = within(plan).getByRole("button", { name: "카드 변경" });
    fireEvent.click(changeCard);
    fireEvent.click(changeCard);
    await waitFor(() => expect(requestBillingAuth).toHaveBeenCalledTimes(1));
    expect(manageApi.startCardChange).toHaveBeenCalledTimes(1);
    expect(manageApi.undoCancelSubscription).not.toHaveBeenCalled();
    expect(requestBillingAuth).toHaveBeenCalledWith({
      method: "CARD",
      successUrl: "https://app.test/billing/card/success?changeId=chg-1",
      failUrl: "https://app.test/billing/card/fail?changeId=chg-1",
    });
  });

  it("카드 변경 성공 후 다시 불러오면(cardStatus active) 안내가 사라지고 8E를 닫으면 초점은 '카드 변경'", async () => {
    let current: BillingSubscriptionResponse = ACTIVE_DELETED;
    vi.mocked(manageApi.fetchBillingSubscription).mockImplementation(() => Promise.resolve(current));
    vi.mocked(manageApi.confirmCardChange).mockImplementation(() => {
      current = ACTIVE;
      return Promise.resolve({ outcome: "succeeded", card: { company: "국민", numberMasked: "****5678" } });
    });
    renderApp([CARD_SUCCESS_URL]);
    const dialog = await screen.findByRole("dialog", { name: "결제 카드가 변경되었어요" });
    expect(screen.queryByText(ACTIVE_NOTICE)).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "확인" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "카드 변경" })).toHaveFocus());
  });

  it("회귀: 카드 정상 toss_active는 안내 없음", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE);
    renderApp(["/billing/manage"]);
    const plan = await screen.findByRole("region", { name: "현재 플랜" });
    expect(plan).not.toHaveTextContent("등록한 카드를 더 이상 쓸 수 없어요.");
  });

  it("회귀: cancel_scheduled 카드 정상은 '구독 계속하기'만", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(CANCEL_SCHEDULED);
    renderApp(["/billing/manage"]);
    const plan = await screen.findByRole("region", { name: "현재 플랜" });
    expect(within(plan).getAllByRole("button").map((b) => b.textContent)).toEqual(["구독 계속하기"]);
    expect(plan).not.toHaveTextContent("등록한 카드를 더 이상 쓸 수 없어요.");
  });

  it("회귀: toss past_due(카드 삭제 아님)는 서버 안내 + 기존 버튼 세 개", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(PAST_DUE);
    renderApp(["/billing/manage"]);
    const plan = await screen.findByRole("region", { name: "현재 플랜" });
    expect(plan).toHaveTextContent("결제가 완료되지 않았어요. 카드를 확인하거나 변경해 주세요.");
    expect(plan).not.toHaveTextContent("등록한 카드를 더 이상 쓸 수 없어요.");
    expect(within(plan).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "카드 변경 후 결제하기",
      "결제 다시 시도",
      "구독 해지",
    ]);
  });

  it("회귀: Apple 구독자는 8D 안내 3문단·버튼 없음, 카드 삭제 안내 없음", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(APPLE_ACTIVE);
    renderApp(["/billing/manage"]);
    const plan = await screen.findByRole("region", { name: "현재 플랜" });
    expect(within(plan).getByText("결제 수단은 App Store에서 바꿀 수 있어요.")).toBeInTheDocument();
    expect(within(plan).getByText("App Store 결제", { selector: "dd" })).toBeInTheDocument();
    expect(within(plan).queryAllByRole("button")).toHaveLength(0);
    expect(plan).not.toHaveTextContent("등록한 카드를 더 이상 쓸 수 없어요.");
  });
});

describe("결제 Phase 3-2 — 카드 삭제 안내(W1), 설정 10C", () => {
  it("toss_active + 카드 삭제: 요약 둘째 줄 '{날짜} 결제 전에 카드를 변경해 주세요'(break-keep), 결제 카드 변경 행은 값 없음", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE_DELETED);
    renderApp(["/settings"]);
    const line = await screen.findByText("2027년 1월 30일 결제 전에 카드를 변경해 주세요");
    expect(line).toHaveClass("break-keep");
    expect(screen.queryByText("다음 결제일 2027년 1월 30일")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "결제 카드 변경" })).toBeInTheDocument();
  });

  it("toss_active + 카드 삭제 + nextBillingDate null: '카드를 변경해 주세요'", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(subscriptionOf({ ...DELETED, nextBillingDate: null }));
    renderApp(["/settings"]);
    expect(await screen.findByText("카드를 변경해 주세요")).toBeInTheDocument();
    expect(screen.queryByText(/결제 전에 카드를 변경해 주세요/)).not.toBeInTheDocument();
  });

  it("회귀: 카드 정상 toss_active는 '다음 결제일 …'", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE);
    renderApp(["/settings"]);
    expect(await screen.findByText("다음 결제일 2027년 1월 30일")).toBeInTheDocument();
  });
});

describe("결제 Phase 3-2 — 장시간 대기 라벨(D-3)", () => {
  it("'결제 다시 시도' 요청 중: 라벨 '결제를 확인하고 있어요' + disabled + aria-busy, 끝나면 원래 화면", async () => {
    let current: BillingSubscriptionResponse = PAST_DUE;
    vi.mocked(manageApi.fetchBillingSubscription).mockImplementation(() => Promise.resolve(current));
    const pending = deferred<{ outcome: "succeeded"; subscription: { currentPeriodEnd: string; nextBillingDate: string } }>();
    vi.mocked(checkout.retryCheckout).mockImplementation(() => pending.promise);
    renderApp(["/billing/manage"]);

    fireEvent.click(await screen.findByRole("button", { name: "결제 다시 시도" }));
    const busy = await screen.findByRole("button", { name: "결제를 확인하고 있어요" });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByRole("button", { name: "결제 다시 시도" })).not.toBeInTheDocument();
    // 다른 버튼 라벨은 그대로.
    expect(screen.getByRole("button", { name: "카드 변경 후 결제하기" })).toBeInTheDocument();

    current = ACTIVE;
    await act(async () => {
      pending.resolve({
        outcome: "succeeded",
        subscription: { currentPeriodEnd: "2027-02-28T15:00:00.000Z", nextBillingDate: "2027-02-28" },
      });
      await pending.promise;
    });
    expect(await screen.findByRole("button", { name: "구독 해지" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "결제를 확인하고 있어요" })).not.toBeInTheDocument();
  });

  it("'구독 계속하기' 요청 중: 라벨 '구독을 다시 시작하고 있어요' + disabled + aria-busy", async () => {
    let current: BillingSubscriptionResponse = CANCEL_SCHEDULED_DELETED;
    vi.mocked(manageApi.fetchBillingSubscription).mockImplementation(() => Promise.resolve(current));
    const pending = deferred<{ status: "active"; nextBillingDate: string; renewalAttempted: boolean }>();
    vi.mocked(manageApi.undoCancelSubscription).mockImplementation(() => pending.promise);
    renderApp(["/billing/manage"]);

    fireEvent.click(await screen.findByRole("button", { name: "구독 계속하기" }));
    const busy = screen.getByRole("button", { name: "구독을 다시 시작하고 있어요" });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute("aria-busy", "true");
    // 카드 변경 버튼은 그대로.
    expect(screen.getByRole("button", { name: "카드 변경" })).toBeEnabled();

    current = ACTIVE_DELETED;
    await act(async () => {
      pending.resolve({ status: "active", nextBillingDate: "2027-01-30", renewalAttempted: false });
      await pending.promise;
    });
    expect(await screen.findByText(ACTIVE_NOTICE)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "구독을 다시 시작하고 있어요" })).not.toBeInTheDocument();
  });

  it("카드 변경 복귀 처리 중: LoadingMark 아래 가운데 제목 '카드 정보를 확인하고 있어요', 알림은 컨테이너 한 곳(role=status)", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE);
    const pending = deferred<{ outcome: "succeeded"; card: { company: string; numberMasked: string } }>();
    vi.mocked(manageApi.confirmCardChange).mockImplementation(() => pending.promise);
    const router = renderApp([CARD_SUCCESS_URL]);

    // A안(design 사후 검수): PaymentResultView processing과 같은 구조 — 컨테이너 한 곳만 status, 마크는 알림 끔, 제목은 가운데 h1.
    const title = await screen.findByRole("heading", { level: 1, name: "카드 정보를 확인하고 있어요" });
    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status).toContainElement(title);
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByText("로딩 중")).toHaveClass("sr-only");
    expect(router.state.location.pathname).toBe("/billing/card/success");

    await act(async () => {
      pending.resolve({ outcome: "succeeded", card: { company: "국민", numberMasked: "****5678" } });
      await pending.promise;
    });
    expect(await screen.findByRole("dialog", { name: "결제 카드가 변경되었어요" })).toBeInTheDocument();
  });
});
