import type { AuthChangeEvent, Session } from "@supabase/supabase-js";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import type {
  BillingRefundQuoteResponse,
  BillingStatusResponse,
  BillingSubscriptionResponse,
  CancelImmediateResponse,
  PaymentItem,
} from "shared-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "../features/auth/AuthProvider";
import { ApiError } from "../shared/api/ApiError";
import { supabase } from "../shared/lib/supabase/client";
import { createFakeSession, type AuthStateListener } from "../test/supabaseTestUtils";
import { routeConfig } from "./routes";

/**
 * 정책 2026-12 P1 — 구독 관리(/billing/manage)의 해지 두 선택지(자동갱신 해지 / 즉시 중도해지·환불)와 견적 확인 흐름.
 * 메모리 라우터 + 실제 `routeConfig` + `AuthProvider`, API 모듈만 mock(billingPhase3.integration.test.tsx와 같은 틀).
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

vi.mock("../shared/api/billingManage", async (importOriginal) => ({
  // 409 quote_changed 해석은 실제 함수(순수 함수, 네트워크 없음).
  changedRefundQuote: (await importOriginal<typeof import("../shared/api/billingManage")>()).changedRefundQuote,
  fetchBillingSubscription: vi.fn(),
  fetchRefundQuote: vi.fn(),
  cancelImmediately: vi.fn(),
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
  vi.mocked(manageApi.fetchRefundQuote).mockReset();
  vi.mocked(manageApi.cancelImmediately).mockReset();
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

const QUOTE: BillingRefundQuoteResponse = {
  amount: 27000,
  basis: "full_unused",
  remainingSeconds: 2_000_000,
  periodEnd: "2027-01-29T15:00:00.000Z",
  periodLastDay: "2027-01-29",
  quotedAt: "2027-01-02T03:00:00.000Z",
  fullRefundDeadline: "2027-01-06T15:00:00.000Z",
  refundMethod: "card_cancel",
  card: { company: "신한", numberMasked: "****1234" },
};

const RESULT: CancelImmediateResponse = {
  status: "refunded",
  requestedAt: "2027-01-02T03:00:00.000Z",
  amount: 27000,
  basis: "full_unused",
  remainingSeconds: 2_000_000,
  refundStatus: "done",
  message: "Basic 이용이 끝났고, 결제한 카드의 승인 취소가 완료됐어요. 카드사에 따라 명세서 반영까지 시간이 걸릴 수 있어요.",
};

const ACTIVE_WITH_IMMEDIATE = subscriptionOf({ actions: { ...NO_ACTIONS, cancel: true, changeCard: true, cancelImmediate: true } });
const REFUNDED = subscriptionOf({
  status: "refunded",
  nextBillingDate: null,
  card: null,
  cardStatus: null,
  actions: NO_ACTIONS,
  notice: "환불이 처리되어 Basic 이용이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요.",
});

describe("정책 2026-12 P1 — 해지 두 선택지", () => {
  it("cancelImmediate 없음(플래그 off): 기존 8C 확인 모달 그대로", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE);
    renderApp(["/billing/manage"]);
    fireEvent.click(await screen.findByRole("button", { name: "구독 해지" }));
    expect(screen.getByRole("alertdialog", { name: "구독을 해지할까요?" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "환불 금액 확인하기" })).not.toBeInTheDocument();
  });

  it("cancelImmediate: PanelDialog(스크롤 카드)에 두 선택지를 같은 모양(중립 pill-glass)으로, 초점은 X(닫기 = 구독 계속하기)", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE_WITH_IMMEDIATE);
    renderApp(["/billing/manage"]);
    fireEvent.click(await screen.findByRole("button", { name: "구독 해지" }));
    const dialog = screen.getByRole("dialog", { name: "구독을 어떻게 해지할까요?" });
    const scheduled = within(dialog).getByRole("button", { name: "자동갱신 해지하기" });
    const immediate = within(dialog).getByRole("button", { name: "환불 금액 확인하기" });
    expect(scheduled.className).toBe(immediate.className);
    expect(scheduled).toHaveClass("bg-glass-fill");
    expect(within(dialog).getByRole("heading", { level: 3, name: "자동갱신 해지" })).toBeInTheDocument();
    expect(within(dialog).getByRole("heading", { level: 3, name: "즉시 해지·환불" })).toBeInTheDocument();
    expect(dialog).toHaveTextContent("1월 29일까지 Basic을 이용하고, 다음 결제부터 멈춰요.");
    expect(dialog).toHaveClass("max-h-[calc(100dvh-2rem)]", "overflow-y-auto");
    expect(within(dialog).getByRole("button", { name: "닫기" })).toHaveFocus();
    expect(within(dialog).getByRole("button", { name: "구독 계속하기" })).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveAttribute("inert");
    // 구분선은 선택지 사이에만(마지막 선택지는 아래 구분선 없음).
    const sections = dialog.querySelectorAll("section");
    expect(sections).toHaveLength(2);
    expect(sections[1]).toHaveClass("last:border-b-0");
  });

  it("두 선택지 화면에서 Escape·'구독 계속하기'는 해지 API 없이 닫는다", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE_WITH_IMMEDIATE);
    renderApp(["/billing/manage"]);
    fireEvent.click(await screen.findByRole("button", { name: "구독 해지" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "구독을 어떻게 해지할까요?" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "구독 해지" }));
    fireEvent.click(screen.getByRole("button", { name: "구독 계속하기" }));
    expect(screen.queryByRole("dialog", { name: "구독을 어떻게 해지할까요?" })).not.toBeInTheDocument();
    expect(manageApi.cancelSubscription).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("button", { name: "구독 해지" })).toHaveFocus());
  });

  it("자동갱신 해지 요청 중: 선택지·계속하기 버튼 모두 disabled + aria-busy, X 비활성", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE_WITH_IMMEDIATE);
    const pending = deferred<{ status: "cancel_scheduled"; usableUntilDate: string; message: string }>();
    vi.mocked(manageApi.cancelSubscription).mockImplementation(() => pending.promise);
    renderApp(["/billing/manage"]);
    fireEvent.click(await screen.findByRole("button", { name: "구독 해지" }));
    const dialog = screen.getByRole("dialog", { name: "구독을 어떻게 해지할까요?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "자동갱신 해지하기" }));
    for (const name of ["자동갱신 해지하기", "환불 금액 확인하기", "구독 계속하기"]) {
      const button = within(dialog).getByRole("button", { name });
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute("aria-busy", "true");
    }
    expect(within(dialog).getByRole("button", { name: "닫기" })).toBeDisabled();
    await act(async () => {
      pending.resolve({ status: "cancel_scheduled", usableUntilDate: "2027-01-29", message: "해지가 예약되었어요." });
      await pending.promise;
    });
    expect(manageApi.cancelSubscription).toHaveBeenCalledTimes(1);
  });

  it("자동갱신 해지하기 → 기존 해지 예약 API(즉시 해지 API는 부르지 않는다)", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE_WITH_IMMEDIATE);
    vi.mocked(manageApi.cancelSubscription).mockResolvedValue({ status: "cancel_scheduled", usableUntilDate: "2027-01-29", message: "해지가 예약되었어요." });
    renderApp(["/billing/manage"]);
    fireEvent.click(await screen.findByRole("button", { name: "구독 해지" }));
    fireEvent.click(screen.getByRole("button", { name: "자동갱신 해지하기" }));
    await waitFor(() => expect(manageApi.cancelSubscription).toHaveBeenCalledTimes(1));
    expect(manageApi.fetchRefundQuote).not.toHaveBeenCalled();
    expect(manageApi.cancelImmediately).not.toHaveBeenCalled();
  });

  it("환불 금액 확인 → 견적(금액·근거·기간·종료·방법) → 즉시 해지·환불 연타도 1회(같은 키, 본 금액 전달) → 결과(확정 금액) → 확인 시 재조회", async () => {
    let current: BillingSubscriptionResponse = ACTIVE_WITH_IMMEDIATE;
    vi.mocked(manageApi.fetchBillingSubscription).mockImplementation(() => Promise.resolve(current));
    vi.mocked(manageApi.fetchRefundQuote).mockResolvedValue(QUOTE);
    const pending = deferred<CancelImmediateResponse>();
    vi.mocked(manageApi.cancelImmediately).mockImplementation(() => pending.promise);
    renderApp(["/billing/manage"]);

    fireEvent.click(await screen.findByRole("button", { name: "구독 해지" }));
    fireEvent.click(screen.getByRole("button", { name: "환불 금액 확인하기" }));
    const dialog = await screen.findByRole("dialog", { name: "즉시 해지하고 환불받을까요?" });
    expect(within(dialog).getByText("27,000원", { selector: "dd" })).toBeInTheDocument();
    expect(within(dialog).getByText("결제 후 7일 안 미사용 — 전액 환불", { selector: "dd" })).toBeInTheDocument();
    expect(within(dialog).getByText("1월 29일까지", { selector: "dd" })).toBeInTheDocument();
    expect(within(dialog).getByText("신청 즉시", { selector: "dd" })).toBeInTheDocument();
    expect(within(dialog).getByText("결제한 카드 승인 취소 (신한 ****1234)", { selector: "dd" })).toBeInTheDocument();
    expect(dialog).toHaveTextContent("즉시 해지·환불은 취소할 수 없어요.");
    expect(dialog).toHaveClass("max-h-[calc(100dvh-2rem)]", "overflow-y-auto");
    expect(within(dialog).getByRole("button", { name: "닫기" })).toHaveFocus();

    const submit = within(dialog).getByRole("button", { name: "즉시 해지·환불" });
    fireEvent.click(submit);
    const busy = within(dialog).getByRole("button", { name: "처리하고 있어요" });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute("aria-busy", "true");
    expect(within(dialog).getByRole("button", { name: "돌아가기" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "닫기" })).toBeDisabled();
    fireEvent.click(busy);
    expect(manageApi.cancelImmediately).toHaveBeenCalledTimes(1);
    const key = vi.mocked(manageApi.cancelImmediately).mock.calls[0]?.[0] ?? "";
    expect(key).toMatch(/^ir-[A-Za-z0-9-]{8,}$/);
    expect(vi.mocked(manageApi.cancelImmediately).mock.calls[0]?.[1]).toEqual({ amount: 27000, basis: "full_unused" });

    current = REFUNDED;
    await act(async () => {
      pending.resolve(RESULT);
      await pending.promise;
    });
    const done = await screen.findByRole("dialog", { name: "즉시 해지·환불을 접수했어요" });
    expect(done).toHaveAccessibleDescription(RESULT.message);
    expect(within(done).getByText("27,000원", { selector: "dd" })).toBeInTheDocument();
    const callsBefore = vi.mocked(manageApi.fetchBillingSubscription).mock.calls.length;
    fireEvent.click(within(done).getByRole("button", { name: "확인" }));
    await waitFor(() => expect(vi.mocked(manageApi.fetchBillingSubscription).mock.calls.length).toBeGreaterThan(callsBefore));
    expect(await screen.findByRole("button", { name: "구독 다시 시작하기" })).toBeInTheDocument();
  });

  it("신청 실패 → 서버 문구 InlineAlert, 다시 누르면 같은 멱등 키", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE_WITH_IMMEDIATE);
    vi.mocked(manageApi.fetchRefundQuote).mockResolvedValue({ ...QUOTE, basis: "prorated", amount: 12345 });
    vi.mocked(manageApi.cancelImmediately)
      .mockRejectedValueOnce(new ApiError("refund_in_progress", "이미 진행 중인 환불이 있어요. 잠시 후 다시 확인해 주세요.", 409))
      .mockResolvedValueOnce({ ...RESULT, amount: 12345, basis: "prorated", refundStatus: "processing", message: "승인 취소를 요청했어요." });
    renderApp(["/billing/manage"]);
    fireEvent.click(await screen.findByRole("button", { name: "구독 해지" }));
    fireEvent.click(screen.getByRole("button", { name: "환불 금액 확인하기" }));
    expect(await screen.findByText("남은 이용 기간만큼 환불", { selector: "dd" })).toBeInTheDocument();
    const dialog = screen.getByRole("dialog", { name: "즉시 해지하고 환불받을까요?" });
    const submit = within(dialog).getByRole("button", { name: "즉시 해지·환불" });
    // Chromium은 누른 버튼이 비활성이 되면 초점을 body로 보낸다. jsdom은 비활성 버튼의 blur를 무시하므로 activeElement를 body로 흉내 낸다.
    const activeSpy = vi.spyOn(document, "activeElement", "get").mockReturnValue(document.body);
    fireEvent.click(submit);
    expect(await screen.findByRole("alert")).toHaveTextContent("이미 진행 중인 환불이 있어요.");
    activeSpy.mockRestore();
    // 실패 뒤 초점이 팝업 밖(body)에 남지 않는다 → "돌아가기".
    expect(within(dialog).getByRole("button", { name: "돌아가기" })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole("button", { name: "즉시 해지·환불" }));
    expect(await screen.findByRole("dialog", { name: "즉시 해지·환불을 접수했어요" })).toHaveTextContent("승인 취소를 요청했어요.");
    const calls = vi.mocked(manageApi.cancelImmediately).mock.calls.map((call) => call[0]);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toBe(calls[1]);
  });

  it("돌아가기 → 즉시 해지 API 없이 닫히고 초점은 '구독 해지'", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE_WITH_IMMEDIATE);
    vi.mocked(manageApi.fetchRefundQuote).mockResolvedValue(QUOTE);
    renderApp(["/billing/manage"]);
    fireEvent.click(await screen.findByRole("button", { name: "구독 해지" }));
    fireEvent.click(screen.getByRole("button", { name: "환불 금액 확인하기" }));
    fireEvent.click(await screen.findByRole("button", { name: "돌아가기" }));
    expect(manageApi.cancelImmediately).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("button", { name: "구독 해지" })).toHaveFocus());
  });

  it("해지 예약(8B) + cancelImmediate: '즉시 해지·환불' 버튼이 견적 확인을 바로 연다", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue({
      ...CANCEL_SCHEDULED,
      actions: { ...CANCEL_SCHEDULED.actions, cancelImmediate: true },
    });
    vi.mocked(manageApi.fetchRefundQuote).mockResolvedValue(QUOTE);
    renderApp(["/billing/manage"]);
    fireEvent.click(await screen.findByRole("button", { name: "즉시 해지·환불" }));
    const dialog = await screen.findByRole("dialog", { name: "즉시 해지하고 환불받을까요?" });
    expect(within(dialog).getByRole("button", { name: "즉시 해지·환불" })).toBeInTheDocument();
    expect(manageApi.fetchRefundQuote).toHaveBeenCalledTimes(1);
  });

  it("409 quote_changed → 해지되지 않은 채 새 견적을 보여 주고 안내, 다시 누르면 새 금액으로 신청 → 결과는 확정 금액", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE_WITH_IMMEDIATE);
    const shown: BillingRefundQuoteResponse = { ...QUOTE, basis: "prorated", amount: 13000 };
    const fresh: BillingRefundQuoteResponse = { ...QUOTE, basis: "prorated", amount: 12000, quotedAt: "2027-01-04T03:00:00.000Z" };
    vi.mocked(manageApi.fetchRefundQuote).mockResolvedValue(shown);
    vi.mocked(manageApi.cancelImmediately)
      .mockRejectedValueOnce(new ApiError("quote_changed", "환불 예정 금액이 바뀌었어요.", 409, { quote: fresh }))
      .mockResolvedValueOnce({ ...RESULT, amount: 12000, basis: "prorated" });
    renderApp(["/billing/manage"]);
    fireEvent.click(await screen.findByRole("button", { name: "구독 해지" }));
    fireEvent.click(screen.getByRole("button", { name: "환불 금액 확인하기" }));
    const dialog = await screen.findByRole("dialog", { name: "즉시 해지하고 환불받을까요?" });
    expect(within(dialog).getByText("13,000원", { selector: "dd" })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "즉시 해지·환불" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("환불 예정 금액이 바뀌었어요. 바뀐 금액을 확인한 뒤 다시 신청해 주세요.");
    expect(within(dialog).getByText("12,000원", { selector: "dd" })).toBeInTheDocument();
    expect(within(dialog).queryByText("13,000원", { selector: "dd" })).not.toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "즉시 해지·환불" }));
    const done = await screen.findByRole("dialog", { name: "즉시 해지·환불을 접수했어요" });
    expect(within(done).getByText("12,000원", { selector: "dd" })).toBeInTheDocument();
    const calls = vi.mocked(manageApi.cancelImmediately).mock.calls;
    expect(calls.map((call) => call[1])).toEqual([
      { amount: 13000, basis: "prorated" },
      { amount: 12000, basis: "prorated" },
    ]);
    expect(calls[0]?.[0]).toBe(calls[1]?.[0]);
  });

  it("작은 차이(409 없음): 결과 화면은 견적이 아니라 서버가 확정한 금액을 보여 준다", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE_WITH_IMMEDIATE);
    vi.mocked(manageApi.fetchRefundQuote).mockResolvedValue({ ...QUOTE, basis: "prorated", amount: 13000 });
    vi.mocked(manageApi.cancelImmediately).mockResolvedValueOnce({ ...RESULT, amount: 12995, basis: "prorated" });
    renderApp(["/billing/manage"]);
    fireEvent.click(await screen.findByRole("button", { name: "구독 해지" }));
    fireEvent.click(screen.getByRole("button", { name: "환불 금액 확인하기" }));
    const dialog = await screen.findByRole("dialog", { name: "즉시 해지하고 환불받을까요?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "즉시 해지·환불" }));
    const done = await screen.findByRole("dialog", { name: "즉시 해지·환불을 접수했어요" });
    expect(within(done).getByText("12,995원", { selector: "dd" })).toBeInTheDocument();
    expect(within(done).queryByText("13,000원", { selector: "dd" })).not.toBeInTheDocument();
  });

  it("근거가 바뀌어 409 quote_changed(전액 → 비례): 새 근거·금액을 보여 주고 다시 확인받는다", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE_WITH_IMMEDIATE);
    vi.mocked(manageApi.fetchRefundQuote).mockResolvedValue(QUOTE);
    const fresh: BillingRefundQuoteResponse = { ...QUOTE, basis: "prorated", amount: 26000 };
    vi.mocked(manageApi.cancelImmediately).mockRejectedValueOnce(new ApiError("quote_changed", "바뀜", 409, { quote: fresh }));
    renderApp(["/billing/manage"]);
    fireEvent.click(await screen.findByRole("button", { name: "구독 해지" }));
    fireEvent.click(screen.getByRole("button", { name: "환불 금액 확인하기" }));
    const dialog = await screen.findByRole("dialog", { name: "즉시 해지하고 환불받을까요?" });
    expect(within(dialog).getByText("결제 후 7일 안 미사용 — 전액 환불", { selector: "dd" })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "즉시 해지·환불" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("환불 예정 금액이 바뀌었어요.");
    expect(within(dialog).getByText("남은 이용 기간만큼 환불", { selector: "dd" })).toBeInTheDocument();
    expect(within(dialog).getByText("26,000원", { selector: "dd" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "즉시 해지·환불을 접수했어요" })).not.toBeInTheDocument();
  });

  it("견적을 불러오는 중 X로 닫은 뒤 늦게 온 견적은 팝업을 다시 열지 않는다", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE_WITH_IMMEDIATE);
    const late = deferred<BillingRefundQuoteResponse>();
    vi.mocked(manageApi.fetchRefundQuote).mockImplementation(() => late.promise);
    renderApp(["/billing/manage"]);
    fireEvent.click(await screen.findByRole("button", { name: "구독 해지" }));
    fireEvent.click(screen.getByRole("button", { name: "환불 금액 확인하기" }));
    const loading = screen.getByRole("dialog", { name: "환불 예정 금액을 확인하고 있어요" });
    fireEvent.click(within(loading).getByRole("button", { name: "닫기" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await act(async () => {
      late.resolve(QUOTE);
      await late.promise;
    });
    expect(screen.queryByRole("dialog", { name: "즉시 해지하고 환불받을까요?" })).not.toBeInTheDocument();
    expect(screen.getByRole("main")).not.toHaveAttribute("inert");
  });

  it("견적 조회 실패 → 오류 팝업, 닫으면 재조회", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE_WITH_IMMEDIATE);
    vi.mocked(manageApi.fetchRefundQuote).mockRejectedValue(
      new ApiError("immediate_refund_unavailable", "지금은 즉시 해지·환불을 신청할 수 없어요. 자동갱신 해지를 이용하거나 고객센터로 문의해 주세요.", 404),
    );
    renderApp(["/billing/manage"]);
    fireEvent.click(await screen.findByRole("button", { name: "구독 해지" }));
    fireEvent.click(screen.getByRole("button", { name: "환불 금액 확인하기" }));
    const error = await screen.findByRole("alertdialog", { name: "환불 예정 금액을 불러오지 못했어요" });
    const before = vi.mocked(manageApi.fetchBillingSubscription).mock.calls.length;
    fireEvent.click(within(error).getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(vi.mocked(manageApi.fetchBillingSubscription).mock.calls.length).toBeGreaterThan(before));
  });
});
