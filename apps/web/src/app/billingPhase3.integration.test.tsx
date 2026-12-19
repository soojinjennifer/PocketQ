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
import { ApiError } from "../shared/api/ApiError";
import { supabase } from "../shared/lib/supabase/client";
import { createFakeSession, type AuthStateListener } from "../test/supabaseTestUtils";
import { routeConfig } from "./routes";

/**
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
const EMPTY = subscriptionOf({
  provider: null,
  status: null,
  planName: null,
  amount: null,
  currentPeriodEnd: null,
  currentPeriodLastDay: null,
  nextBillingDate: null,
  card: null,
  cardStatus: null,
  actions: NO_ACTIONS,
  recentPayments: [],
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

describe("결제 Phase 3-1 — 구독 관리(/billing/manage)", () => {
  it("8A 토스 구독 중: 헤더 '설정' 뒤로 가기, 제목, 플랜 정보 행, 버튼, 최근 결제 1건 표", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(
      subscriptionOf({ recentPayments: [PAYMENT, FAILED_PAYMENT] }),
    );
    renderApp(["/billing/manage"]);

    expect(await screen.findByRole("heading", { level: 1, name: "구독 결제" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "구독 관리" })).toBeInTheDocument();
    // 공통 틀(TitledPage): h1 하나 > h2 섹션 제목 하나(폭 1040) > 카드 h3 두 개, 알림 status는 틀 밖 형제.
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual(["구독 관리"]);
    expect(screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent)).toEqual([
      "현재 플랜",
      "결제내역",
    ]);
    const manageSection = screen.getByRole("region", { name: "구독 관리" });
    expect(manageSection).toHaveClass("w-full", "max-w-[1040px]", "gap-3");
    expect(manageSection).toContainElement(screen.getByRole("heading", { level: 3, name: "현재 플랜" }));
    const status = manageSection.parentElement?.nextElementSibling;
    expect(status).toHaveAttribute("role", "status");
    expect(manageSection).not.toContainElement(status as HTMLElement);
    expect(screen.getByRole("link", { name: "설정" })).toHaveAttribute("href", "/settings");
    // NavTabBar 없음(DN-1).
    expect(screen.queryByRole("link", { name: "문제풀기" })).not.toBeInTheDocument();

    const plan = screen.getByRole("region", { name: "현재 플랜" });
    expect(within(plan).getByText("Basic", { selector: "dd" })).toBeInTheDocument();
    expect(within(plan).getByText("2027년 1월 30일", { selector: "dd" })).toBeInTheDocument();
    expect(within(plan).getByText("신한 ****1234", { selector: "dd" })).toBeInTheDocument();
    expect(within(plan).queryByText("보호자 동의")).not.toBeInTheDocument();
    const buttons = within(plan).getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual(["카드 변경", "구독 해지"]);

    const history = screen.getByRole("region", { name: "결제내역" });
    const table = within(history).getByRole("table", { name: "결제내역" });
    // 머리 행 + 최근 1건만(DN-5).
    expect(within(table).getAllByRole("row")).toHaveLength(2);
    expect(within(table).getByText("2026.12.30")).toBeInTheDocument();
    expect(within(table).getByText("12.30 ~ 1.29")).toBeInTheDocument();
    expect(within(table).getByText("27,000원")).toBeInTheDocument();
    const receipt = within(table).getByRole("link", { name: "보기 2026.12.30 영수증 (새 탭)" });
    expect(receipt).toHaveAttribute("href", "https://receipt.example.test/ord-1");
    expect(receipt).toHaveAttribute("target", "_blank");
    // "전체 보기" 링크 없음.
    expect(screen.queryByRole("link", { name: /전체 보기/ })).not.toBeInTheDocument();
  });

  it("보호자 동의(만 19세 미만)는 '완료 · 이름 · M월 D일' 행으로 보인다", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(
      subscriptionOf({ guardian: { status: "approved", decidedAt: "2026-12-30T01:00:00.000Z", nameMasked: "김*희" } }),
    );
    renderApp(["/billing/manage"]);
    expect(await screen.findByText("완료 · 김*희 · 12월 30일", { selector: "dd" })).toBeInTheDocument();
  });

  it("8C: 구독 해지 → 확인 모달(초점 '구독 계속하기', 배경 inert) → 해지 예약하기 연타도 1회 → 8B, 초점은 '구독 계속하기'", async () => {
    let current: BillingSubscriptionResponse = ACTIVE;
    vi.mocked(manageApi.fetchBillingSubscription).mockImplementation(() => Promise.resolve(current));
    const pending = deferred<{ status: "cancel_scheduled"; usableUntilDate: string; message: string }>();
    vi.mocked(manageApi.cancelSubscription).mockImplementation(() => pending.promise);
    renderApp(["/billing/manage"]);

    fireEvent.click(await screen.findByRole("button", { name: "구독 해지" }));
    const dialog = screen.getByRole("alertdialog", { name: "구독을 해지할까요?" });
    expect(dialog).toHaveTextContent("1월 29일까지 이용할 수 있고, 이후 결제는 진행되지 않아요.");
    // Figma 2문단 고정 줄바꿈(whitespace-pre-line + \n).
    const description = dialog.querySelector("p");
    expect(description?.textContent).toBe("1월 29일까지 이용할 수 있고,\n이후 결제는 진행되지 않아요.");
    expect(description).toHaveClass("whitespace-pre-line");
    expect(dialog).not.toHaveAttribute("aria-live");
    const keep = within(dialog).getByRole("button", { name: "구독 계속하기" });
    const confirm = within(dialog).getByRole("button", { name: "해지 예약하기" });
    expect(keep).toHaveFocus();
    // 두 버튼 모두 brand-deep(DN-2), Figma 순서 왼쪽 "해지 예약하기" / 오른쪽 "구독 계속하기".
    expect(within(dialog).getAllByRole("button").map((b) => b.textContent)).toEqual(["해지 예약하기", "구독 계속하기"]);
    expect(keep).toHaveClass("text-brand-deep");
    expect(screen.getByRole("main")).toHaveAttribute("inert");
    expect(screen.getByRole("banner")).toHaveAttribute("inert");

    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(manageApi.cancelSubscription).toHaveBeenCalledTimes(1);
    // 요청 중에는 모달을 유지한다.
    expect(screen.getByRole("alertdialog", { name: "구독을 해지할까요?" })).toBeInTheDocument();

    current = CANCEL_SCHEDULED;
    await act(async () => {
      pending.resolve({ status: "cancel_scheduled", usableUntilDate: "2027-01-29", message: "구독 해지가 예약되었어요. 1월 29일까지 이용할 수 있어요." });
      await pending.promise;
    });

    const undo = await screen.findByRole("button", { name: "구독 계속하기" });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(screen.getByRole("main")).not.toHaveAttribute("inert");
    expect(screen.getByText("Basic(해지 예약)", { selector: "dd" })).toBeInTheDocument();
    expect(screen.getByText("1월 29일까지 이용 가능", { selector: "dd" })).toBeInTheDocument();
    expect(screen.queryByText("다음 결제일")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "카드 변경" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "구독 해지" })).not.toBeInTheDocument();
    await waitFor(() => expect(undo).toHaveFocus());
    expect(screen.getByRole("status")).toHaveTextContent("구독 해지가 예약되었어요. 1월 29일까지 이용할 수 있어요.");
  });

  it("8C에서 '구독 계속하기'를 누르면 API 없이 닫히고 초점은 '구독 해지'로 돌아온다", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE);
    renderApp(["/billing/manage"]);
    const cancelButton = await screen.findByRole("button", { name: "구독 해지" });
    fireEvent.click(cancelButton);
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "구독 계속하기" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(manageApi.cancelSubscription).not.toHaveBeenCalled();
    await waitFor(() => expect(cancelButton).toHaveFocus());
  });

  it("해지 실패는 모달을 닫고 서버 문구 InlineAlert", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE);
    vi.mocked(manageApi.cancelSubscription).mockRejectedValue(
      new ApiError("internal_error", "지금은 해지할 수 없어요.", 500),
    );
    renderApp(["/billing/manage"]);
    fireEvent.click(await screen.findByRole("button", { name: "구독 해지" }));
    fireEvent.click(screen.getByRole("button", { name: "해지 예약하기" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("지금은 해지할 수 없어요.");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("8B '구독 계속하기': 연타해도 undo 1회 → 재조회해 8A로", async () => {
    let current: BillingSubscriptionResponse = CANCEL_SCHEDULED;
    vi.mocked(manageApi.fetchBillingSubscription).mockImplementation(() => Promise.resolve(current));
    const pending = deferred<{ status: "active"; nextBillingDate: string; renewalAttempted: boolean }>();
    vi.mocked(manageApi.undoCancelSubscription).mockImplementation(() => pending.promise);
    renderApp(["/billing/manage"]);

    const undo = await screen.findByRole("button", { name: "구독 계속하기" });
    fireEvent.click(undo);
    expect(undo).toBeDisabled();
    expect(undo).toHaveAttribute("aria-busy", "true");
    fireEvent.click(undo);
    expect(manageApi.undoCancelSubscription).toHaveBeenCalledTimes(1);

    current = ACTIVE;
    await act(async () => {
      pending.resolve({ status: "active", nextBillingDate: "2027-01-30", renewalAttempted: false });
      await pending.promise;
    });
    const cancelButton = await screen.findByRole("button", { name: "구독 해지" });
    expect(screen.getByText("2027년 1월 30일", { selector: "dd" })).toBeInTheDocument();
    await waitFor(() => expect(cancelButton).toHaveFocus());
  });

  it("8B '구독 계속하기' 403 guardian_consent_required → 서버 문구, 8B 유지", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(CANCEL_SCHEDULED);
    vi.mocked(manageApi.undoCancelSubscription).mockRejectedValue(
      new ApiError("guardian_consent_required", "보호자 동의가 필요해요.", 403),
    );
    renderApp(["/billing/manage"]);
    fireEvent.click(await screen.findByRole("button", { name: "구독 계속하기" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("보호자 동의가 필요해요.");
    expect(screen.getByRole("button", { name: "구독 계속하기" })).toBeEnabled();
    expect(manageApi.fetchBillingSubscription).toHaveBeenCalledTimes(1);
  });

  it("8B '구독 계속하기' 409 period_ended → 서버 문구 + 재조회(만료 화면)", async () => {
    let current: BillingSubscriptionResponse = CANCEL_SCHEDULED;
    vi.mocked(manageApi.fetchBillingSubscription).mockImplementation(() => Promise.resolve(current));
    vi.mocked(manageApi.undoCancelSubscription).mockImplementation(() => {
      current = subscriptionOf({ status: "expired", nextBillingDate: null, actions: NO_ACTIONS });
      return Promise.reject(new ApiError("period_ended", "이용 기간이 끝났어요. 구독을 새로 신청해 주세요.", 409));
    });
    renderApp(["/billing/manage"]);
    fireEvent.click(await screen.findByRole("button", { name: "구독 계속하기" }));
    expect(await screen.findByText("이용 종료", { selector: "dd" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("이용 기간이 끝났어요. 구독을 새로 신청해 주세요.");
    expect(manageApi.fetchBillingSubscription).toHaveBeenCalledTimes(2);
  });

  it("8B '구독 계속하기' 409 cancel_not_undoable(화면이 열린 채 관리자 해지 예약) → 서버 문구 + 재조회('구독 계속하기' 사라짐)", async () => {
    let current: BillingSubscriptionResponse = CANCEL_SCHEDULED;
    const message = "환불 처리로 해지된 구독이라 해지를 취소할 수 없어요. 이용 기간이 끝난 뒤 다시 구독해 주세요.";
    vi.mocked(manageApi.fetchBillingSubscription).mockImplementation(() => Promise.resolve(current));
    vi.mocked(manageApi.undoCancelSubscription).mockImplementation(() => {
      current = { ...CANCEL_SCHEDULED, canUndoCancel: false, actions: { ...NO_ACTIONS, changeCard: true } };
      return Promise.reject(new ApiError("cancel_not_undoable", message, 409));
    });
    renderApp(["/billing/manage"]);
    fireEvent.click(await screen.findByRole("button", { name: "구독 계속하기" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    await waitFor(() => expect(manageApi.fetchBillingSubscription).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("button", { name: "구독 계속하기" })).not.toBeInTheDocument());
  });

  it("past_due: 서버 안내 문구 상자 + '카드 변경 후 결제하기'·'결제 다시 시도'·'구독 해지'", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(
      subscriptionOf({
        status: "past_due",
        nextBillingDate: null,
        usableUntilDate: "2027-01-29",
        actions: { ...NO_ACTIONS, cancel: true, changeCard: true, retry: true },
        notice: "결제가 완료되지 않았어요. 카드를 확인하거나 변경해 주세요. 1월 29일까지 이용할 수 있어요.",
        recentPayments: [FAILED_PAYMENT],
      }),
    );
    renderApp(["/billing/manage"]);
    const plan = await screen.findByRole("region", { name: "현재 플랜" });
    expect(within(plan).getByText("Basic", { selector: "dd" })).toBeInTheDocument();
    expect(within(plan).getByText("1월 29일까지 이용 가능", { selector: "dd" })).toBeInTheDocument();
    expect(plan).toHaveTextContent("결제가 완료되지 않았어요. 카드를 확인하거나 변경해 주세요.");
    expect(within(plan).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "카드 변경 후 결제하기",
      "결제 다시 시도",
      "구독 해지",
    ]);
    // 실패 행: 상태 글자만, 영수증 "-".
    const table = screen.getByRole("table", { name: "결제내역" });
    expect(within(table).getByText("실패")).toBeInTheDocument();
    expect(within(table).queryByRole("link")).not.toBeInTheDocument();
  });

  it("past_due 서버 문구가 없으면 L1 §4.1 문구", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(
      subscriptionOf({ status: "past_due", nextBillingDate: null, actions: { ...NO_ACTIONS, changeCard: true } }),
    );
    renderApp(["/billing/manage"]);
    expect(
      await screen.findByText("결제가 완료되지 않아 Basic 이용이 멈췄어요. 카드를 확인해 주세요."),
    ).toBeInTheDocument();
  });

  it("past_due '결제 다시 시도': {} → 400 consentRequired면 동의 두 개 후 동의 값으로 다시 → 성공하면 재조회(8A)", async () => {
    let current = subscriptionOf({
      status: "past_due",
      nextBillingDate: null,
      usableUntilDate: "2027-01-29",
      actions: { ...NO_ACTIONS, cancel: true, changeCard: true, retry: true },
    });
    vi.mocked(manageApi.fetchBillingSubscription).mockImplementation(() => Promise.resolve(current));
    vi.mocked(checkout.retryCheckout)
      .mockRejectedValueOnce(
        new ApiError("validation_error", "결제 조건에 다시 동의해 주세요.", 400, { consentRequired: true }),
      )
      .mockImplementationOnce(() => {
        current = ACTIVE;
        return Promise.resolve({
          outcome: "succeeded",
          subscription: { currentPeriodEnd: "2027-02-28T15:00:00.000Z", nextBillingDate: "2027-02-28" },
        });
      });
    renderApp(["/billing/manage"]);

    fireEvent.click(await screen.findByRole("button", { name: "결제 다시 시도" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("결제 조건에 다시 동의해 주세요.");
    expect(checkout.retryCheckout).toHaveBeenNthCalledWith(1, {});
    const retry = screen.getByRole("button", { name: "결제 다시 시도" });
    expect(retry).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "(필수) 정기결제(자동결제)에 동의합니다" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "(필수) 이용약관·환불정책에 동의합니다 (v1.2)" }));
    expect(retry).toBeEnabled();
    fireEvent.click(retry);

    expect(await screen.findByText("2027년 1월 30일", { selector: "dd" })).toBeInTheDocument();
    expect(checkout.retryCheckout).toHaveBeenNthCalledWith(2, { agreeRecurring: true, agreeTermsRefund: true });
    expect(screen.queryByRole("button", { name: "결제 다시 시도" })).not.toBeInTheDocument();
  });

  it("past_due 재결제 payment_failed → 서버 실패 문구 InlineAlert", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(
      subscriptionOf({ status: "past_due", nextBillingDate: null, actions: { ...NO_ACTIONS, retry: true } }),
    );
    vi.mocked(checkout.retryCheckout).mockResolvedValue({
      outcome: "payment_failed",
      failure: { code: "REJECT", message: "카드사에서 결제를 거절했어요." },
    });
    renderApp(["/billing/manage"]);
    fireEvent.click(await screen.findByRole("button", { name: "결제 다시 시도" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("카드사에서 결제를 거절했어요.");
  });

  it("만료: '이용 종료' + L1 문구, '구독 다시 시작하기'는 구독 신청으로", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(
      subscriptionOf({ status: "expired", nextBillingDate: null, actions: NO_ACTIONS }),
    );
    const router = renderApp(["/billing/manage"]);
    expect(await screen.findByText("이용 종료", { selector: "dd" })).toBeInTheDocument();
    expect(screen.queryByText("등록 카드")).not.toBeInTheDocument();
    expect(
      screen.getByText("결제가 완료되지 않아 Basic 이용이 멈췄어요. 카드를 확인해 주세요."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "카드 변경 후 결제하기" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "구독 다시 시작하기" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/billing/subscribe"));
  });

  it("카드 삭제(cardStatus=deleted)면 '등록 카드' 행을 그리지 않는다", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(subscriptionOf({ cardStatus: "deleted" }));
    renderApp(["/billing/manage"]);
    await screen.findByRole("heading", { level: 1, name: "구독 결제" });
    expect(screen.queryByText("등록 카드")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "카드 변경" })).toBeInTheDocument();
  });

  it("8D Apple: App Store 결제 행·안내 3문단·영수증 안내, 웹에는 버튼 없음", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(
      subscriptionOf({
        provider: "apple",
        // 3A W2: "다음 갱신 예정"은 서버 nextBillingDate(active + 자동 갱신)를 쓴다.
        nextBillingDate: "2027-01-30",
        card: null,
        cardStatus: null,
        actions: { ...NO_ACTIONS, manageInAppStore: true },
        recentPayments: [{ ...PAYMENT, provider: "apple", kind: "apple", amount: null, receiptUrl: null, receiptNote: "Apple 구매 내역에서 확인할 수 있어요" }],
      }),
    );
    renderApp(["/billing/manage"]);
    const plan = await screen.findByRole("region", { name: "현재 플랜" });
    expect(within(plan).getByText("Basic · App Store 결제", { selector: "dd" })).toBeInTheDocument();
    expect(within(plan).getByText("1월 30일", { selector: "dd" })).toBeInTheDocument();
    expect(within(plan).getByText("App Store 결제", { selector: "dd" })).toBeInTheDocument();
    expect(plan).toHaveTextContent("결제 수단은 App Store에서 바꿀 수 있어요.");
    expect(plan).toHaveTextContent("환불은 Apple에 요청할 수 있어요.");
    expect(plan).toHaveTextContent("웹에서는 iPad 설정 > Apple 계정 > 구독에서 관리할 수 있어요.");
    expect(within(plan).queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /App Store에서 구독 관리/ })).not.toBeInTheDocument();
    expect(screen.getByText("영수증은 Apple 구매 내역에서 확인할 수 있어요.")).toBeInTheDocument();
    expect(within(screen.getByRole("table")).getAllByText("-").length).toBeGreaterThanOrEqual(2);
  });

  it("결제 내역 0건이면 표 대신 '결제 내역이 없어요'", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(subscriptionOf({ recentPayments: [] }));
    renderApp(["/billing/manage"]);
    expect(await screen.findByText("결제 내역이 없어요")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("구독 이력이 없으면(provider=null) 구독 신청으로 replace", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(EMPTY);
    const router = renderApp(["/settings", "/billing/manage"]);
    await waitFor(() => expect(router.state.location.pathname).toBe("/billing/subscribe"));
    expect(router.state.historyAction).toBe("REPLACE");
  });

  it("로딩 중 LoadingMark → 조회 실패면 서버 문구 + '다시 시도'로 다시 조회", async () => {
    const first = deferred<BillingSubscriptionResponse>();
    vi.mocked(manageApi.fetchBillingSubscription)
      .mockImplementationOnce(() => first.promise.then(() => Promise.reject(new ApiError("internal_error", "구독 정보를 불러오지 못했어요.", 500))))
      .mockResolvedValueOnce(ACTIVE);
    renderApp(["/billing/manage"]);
    expect((await screen.findByText("로딩 중")).closest('[role="status"]')).toBeInTheDocument();
    await act(async () => {
      first.resolve(ACTIVE);
      await first.promise;
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("구독 정보를 불러오지 못했어요.");
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(await screen.findByRole("heading", { level: 1, name: "구독 결제" })).toBeInTheDocument();
  });

  it("비로그인으로 /billing/manage에 오면 로그인 화면으로(보호 라우트)", async () => {
    vi.mocked(supabase.auth.getSession).mockResolvedValue({
      data: { session: null },
      error: null,
    });
    const router = renderApp(["/billing/manage"]);
    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    expect(manageApi.fetchBillingSubscription).not.toHaveBeenCalled();
  });
});

describe("결제 Phase 3-1 — 카드 변경", () => {
  it("'카드 변경' 연타: start 1회 → 토스 카드 등록창(서버 URL)", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE);
    renderApp(["/billing/manage"]);
    const button = await screen.findByRole("button", { name: "카드 변경" });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(requestBillingAuth).toHaveBeenCalledTimes(1));
    expect(manageApi.startCardChange).toHaveBeenCalledTimes(1);
    expect(requestBillingAuth).toHaveBeenCalledWith({
      method: "CARD",
      successUrl: "https://app.test/billing/card/success?changeId=chg-1",
      failUrl: "https://app.test/billing/card/fail?changeId=chg-1",
    });
  });

  it("카드 변경 시작 409 conflict → 8F가 아니라 InlineAlert", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE);
    vi.mocked(manageApi.startCardChange).mockRejectedValue(
      new ApiError("conflict", "진행 중인 결제가 있어요. 잠시 후 다시 시도해 주세요.", 409),
    );
    renderApp(["/billing/manage"]);
    fireEvent.click(await screen.findByRole("button", { name: "카드 변경" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("진행 중인 결제가 있어요.");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(requestBillingAuth).not.toHaveBeenCalled();
  });

  it("success URL(StrictMode) → confirm 1회 → /billing/manage 8E(초점 '확인') → 닫으면 state 비우고 초점 '카드 변경'", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE);
    vi.mocked(manageApi.confirmCardChange).mockResolvedValue({
      outcome: "succeeded",
      card: { company: "국민", numberMasked: "****5678" },
    });
    const router = renderApp([CARD_SUCCESS_URL], { strict: true });

    const dialog = await screen.findByRole("dialog", { name: "결제 카드가 변경되었어요" });
    expect(dialog).toHaveTextContent("다음 결제일부터 새 카드로 결제돼요.");
    expect(router.state.location.pathname).toBe("/billing/manage");
    expect(router.state.historyAction).toBe("REPLACE");
    expect(manageApi.confirmCardChange).toHaveBeenCalledTimes(1);
    expect(manageApi.confirmCardChange).toHaveBeenCalledWith({
      changeId: "chg-1",
      authKey: "auth-xyz",
      customerKey: "cust-1",
    });
    const ok = within(dialog).getByRole("button", { name: "확인" });
    expect(ok).toHaveFocus();
    expect(screen.getByRole("main")).toHaveAttribute("inert");

    fireEvent.click(ok);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(router.state.location.state).toBeNull());
    expect(router.state.location.pathname).toBe("/billing/manage");
    await waitFor(() => expect(screen.getByRole("button", { name: "카드 변경" })).toHaveFocus());
  });

  it("confirm auth_failed → 8F: 왼쪽 '취소하기'·오른쪽 '다시하기'(초점), 다시하기는 카드 변경 재시작", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE);
    vi.mocked(manageApi.confirmCardChange).mockResolvedValue({
      outcome: "auth_failed",
      failure: { code: "INVALID_CARD", message: "서버 문구는 쓰지 않는다" },
    });
    const router = renderApp([CARD_SUCCESS_URL]);

    const dialog = await screen.findByRole("alertdialog", { name: "카드 변경이 완료되지 않았어요" });
    expect(dialog).toHaveTextContent("기존 카드로 계속 결제돼요. 카드를 확인한 뒤 다시 시도해 주세요.");
    expect(dialog.querySelector("p")?.textContent).toBe("기존 카드로 계속 결제돼요.\n카드를 확인한 뒤 다시 시도해 주세요.");
    expect(dialog).not.toHaveTextContent("서버 문구는 쓰지 않는다");
    expect(within(dialog).getAllByRole("button").map((b) => b.textContent)).toEqual(["취소하기", "다시하기"]);
    const again = within(dialog).getByRole("button", { name: "다시하기" });
    expect(again).toHaveFocus();
    expect(again).toHaveClass("text-brand-deep");

    fireEvent.click(again);
    await waitFor(() => expect(requestBillingAuth).toHaveBeenCalledTimes(1));
    expect(manageApi.startCardChange).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    await waitFor(() => expect(router.state.location.state).toBeNull());
  });

  it("/billing/card/fail(토스 창 취소) → confirm 없이 8F → '취소하기'로 닫기", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE);
    renderApp(["/billing/card/fail?changeId=chg-1&code=PAY_PROCESS_CANCELED&message=x"]);
    const dialog = await screen.findByRole("alertdialog", { name: "카드 변경이 완료되지 않았어요" });
    expect(manageApi.confirmCardChange).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "취소하기" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(manageApi.startCardChange).not.toHaveBeenCalled();
  });

  it("confirm 서버 오류(409 checkout_session_invalid)도 8F", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE);
    vi.mocked(manageApi.confirmCardChange).mockRejectedValue(
      new ApiError("checkout_session_invalid", "세션이 만료됐어요.", 409),
    );
    renderApp([CARD_SUCCESS_URL]);
    expect(await screen.findByRole("alertdialog", { name: "카드 변경이 완료되지 않았어요" })).toBeInTheDocument();
  });

  it("processing이면 LoadingMark 화면에서 3초 간격 재확인 → succeeded면 8E", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE);
    vi.mocked(manageApi.confirmCardChange)
      .mockResolvedValueOnce({ outcome: "processing" })
      .mockResolvedValueOnce({ outcome: "succeeded", card: { company: "국민", numberMasked: "****5678" } });
    const router = renderApp([CARD_SUCCESS_URL]);

    // 3-2 D-3: 최대 120초 대기라 보이는 한 줄 문구(LoadingMark label).
    expect((await screen.findByText("카드 정보를 확인하고 있어요")).closest('[role="status"]')).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "설정" })).toBeInTheDocument();
    await waitFor(() => expect(manageApi.confirmCardChange).toHaveBeenCalledTimes(1));
    expect(router.state.location.pathname).toBe("/billing/card/success");
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    expect(await screen.findByRole("dialog", { name: "결제 카드가 변경되었어요" })).toBeInTheDocument();
    expect(manageApi.confirmCardChange).toHaveBeenCalledTimes(2);
  });

  it("쿼리가 없으면 confirm 없이 8F", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE);
    renderApp(["/billing/card/success?changeId=chg-1"]);
    expect(await screen.findByRole("alertdialog", { name: "카드 변경이 완료되지 않았어요" })).toBeInTheDocument();
    expect(manageApi.confirmCardChange).not.toHaveBeenCalled();
  });
});

describe("결제 Phase 3-1 — 사후 검수 초점·문구 보완", () => {
  it("8B(카드 변경 버튼 없음)에서 8E를 닫으면 초점은 플랜 카드 제목(tabIndex=-1)", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue({
      ...CANCEL_SCHEDULED,
      actions: { ...NO_ACTIONS, undoCancel: true },
    });
    vi.mocked(manageApi.confirmCardChange).mockResolvedValue({ outcome: "succeeded" });
    renderApp([CARD_SUCCESS_URL]);
    const dialog = await screen.findByRole("dialog", { name: "결제 카드가 변경되었어요" });
    fireEvent.click(within(dialog).getByRole("button", { name: "확인" }));
    const title = screen.getByRole("heading", { level: 3, name: "현재 플랜" });
    await waitFor(() => expect(title).toHaveFocus());
    expect(title).toHaveAttribute("tabindex", "-1");
  });

  it("8F '다시하기'가 시작 단계에서 실패하면 InlineAlert + 초점은 '카드 변경'", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE);
    vi.mocked(manageApi.startCardChange).mockRejectedValue(
      new ApiError("conflict", "진행 중인 결제가 있어요.", 409),
    );
    renderApp(["/billing/card/fail?changeId=chg-1"]);
    const dialog = await screen.findByRole("alertdialog", { name: "카드 변경이 완료되지 않았어요" });
    fireEvent.click(within(dialog).getByRole("button", { name: "다시하기" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("진행 중인 결제가 있어요.");
    await waitFor(() => expect(screen.getByRole("button", { name: "카드 변경" })).toHaveFocus());
    expect(requestBillingAuth).not.toHaveBeenCalled();
  });

  it("8B에서 8F '다시하기' 실패 → 돌려줄 버튼이 없으면 플랜 카드 제목", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue({
      ...CANCEL_SCHEDULED,
      actions: { ...NO_ACTIONS, undoCancel: true },
    });
    vi.mocked(manageApi.startCardChange).mockRejectedValue(new ApiError("billing_unavailable", "지금은 카드를 변경할 수 없어요.", 403));
    renderApp(["/billing/card/fail?changeId=chg-1"]);
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "다시하기" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("지금은 카드를 변경할 수 없어요.");
    await waitFor(() => expect(screen.getByRole("heading", { level: 3, name: "현재 플랜" })).toHaveFocus());
  });

  it("환불(refunded)은 '이용 종료'만, 결제 실패 문구를 띄우지 않는다", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(
      subscriptionOf({ status: "refunded", nextBillingDate: null, actions: NO_ACTIONS }),
    );
    renderApp(["/billing/manage"]);
    expect(await screen.findByText("이용 종료", { selector: "dd" })).toBeInTheDocument();
    expect(screen.queryByText(/Basic 이용이 멈췄어요/)).not.toBeInTheDocument();
  });

  it("해지 취소 응답에 서버 문구가 있으면 같은 role=status로 알린다", async () => {
    let current: BillingSubscriptionResponse = CANCEL_SCHEDULED;
    vi.mocked(manageApi.fetchBillingSubscription).mockImplementation(() => Promise.resolve(current));
    vi.mocked(manageApi.undoCancelSubscription).mockImplementation(() => {
      current = ACTIVE;
      // 현재 타입에는 message가 없다 — 서버가 줄 때를 대비한 처리 확인.
      return Promise.resolve({ status: "active", nextBillingDate: "2027-01-30", renewalAttempted: false, message: "구독이 계속돼요." } as never);
    });
    renderApp(["/billing/manage"]);
    fireEvent.click(await screen.findByRole("button", { name: "구독 계속하기" }));
    await screen.findByRole("button", { name: "구독 해지" });
    const status = screen.getAllByRole("status").find((node) => node.classList.contains("sr-only"));
    expect(status).toHaveTextContent("구독이 계속돼요.");
  });

  it("해지 취소 응답에 문구가 없으면 알림 없이 초점 이동만", async () => {
    let current: BillingSubscriptionResponse = CANCEL_SCHEDULED;
    vi.mocked(manageApi.fetchBillingSubscription).mockImplementation(() => Promise.resolve(current));
    vi.mocked(manageApi.undoCancelSubscription).mockImplementation(() => {
      current = ACTIVE;
      return Promise.resolve({ status: "active", nextBillingDate: "2027-01-30", renewalAttempted: false });
    });
    renderApp(["/billing/manage"]);
    fireEvent.click(await screen.findByRole("button", { name: "구독 계속하기" }));
    const cancelButton = await screen.findByRole("button", { name: "구독 해지" });
    await waitFor(() => expect(cancelButton).toHaveFocus());
    expect(screen.getByRole("status")).toHaveTextContent("");
  });
});

describe("결제 Phase 3-1 — 결제 내역·청구서(/billing/payments)", () => {
  it("첫 페이지(실패 행 포함) → '더 보기'로 다음 페이지를 붙이고, 마지막이면 버튼이 사라진다", async () => {
    const second = deferred<{ items: PaymentItem[]; nextCursor: string | null }>();
    vi.mocked(manageApi.fetchPaymentHistory)
      .mockResolvedValueOnce({ items: [FAILED_PAYMENT, PAYMENT], nextCursor: "cur-2" })
      .mockImplementationOnce(() => second.promise);
    renderApp(["/billing/payments"]);

    expect(await screen.findByRole("heading", { level: 1, name: "결제 내역·청구서" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "설정" })).toHaveAttribute("href", "/settings");
    // 공통 틀(TitledPage): h1 하나 > h2 "결제 내역"(폭 720, 표와 같은 폭) > 표.
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual(["결제 내역"]);
    const historySection = screen.getByRole("region", { name: "결제 내역" });
    expect(historySection).toHaveClass("w-full", "max-w-[720px]", "gap-3");
    expect(historySection).toContainElement(screen.getByRole("table", { name: "결제 내역·청구서" }));
    const table = screen.getByRole("table", { name: "결제 내역·청구서" });
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(within(table).getByText("실패")).toBeInTheDocument();
    expect(screen.getByText("영수증(청구서)은 토스페이먼츠 영수증 페이지로 열려요.")).toBeInTheDocument();
    expect(manageApi.fetchPaymentHistory).toHaveBeenNthCalledWith(1, null);

    const more = screen.getByRole("button", { name: "더 보기" });
    more.focus();
    fireEvent.click(more);
    expect(more).toBeDisabled();
    fireEvent.click(more);
    expect(manageApi.fetchPaymentHistory).toHaveBeenCalledTimes(2);
    expect(manageApi.fetchPaymentHistory).toHaveBeenNthCalledWith(2, "cur-2");

    await act(async () => {
      second.resolve({ items: [{ ...PAYMENT, id: "ord-0", paidDate: "2026-11-30" }], nextCursor: null });
      await second.promise;
    });
    await waitFor(() => expect(within(table).getAllByRole("row")).toHaveLength(4));
    expect(within(table).getByText("2026.11.30")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "더 보기" })).not.toBeInTheDocument();
    // 버튼이 사라져도 초점은 문서로 떨어지지 않고 새로 붙은 첫 행으로(DN-19).
    const newRow = within(table).getByText("2026.11.30").closest("tr");
    await waitFor(() => expect(newRow).toHaveFocus());
    expect(newRow).toHaveAttribute("tabindex", "-1");
    expect(document.body).not.toHaveFocus();
  });

  it("'더 보기' 실패는 이미 불러온 행을 두고 서버 문구", async () => {
    vi.mocked(manageApi.fetchPaymentHistory)
      .mockResolvedValueOnce({ items: [PAYMENT], nextCursor: "cur-2" })
      .mockRejectedValueOnce(new ApiError("internal_error", "결제 내역을 불러오지 못했어요.", 500));
    renderApp(["/billing/payments"]);
    fireEvent.click(await screen.findByRole("button", { name: "더 보기" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("결제 내역을 불러오지 못했어요.");
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "더 보기" })).toBeEnabled();
  });

  it("0건이면 '결제 내역이 없어요', 더 보기 없음", async () => {
    vi.mocked(manageApi.fetchPaymentHistory).mockResolvedValue({ items: [], nextCursor: null });
    renderApp(["/billing/payments"]);
    expect(await screen.findByText("결제 내역이 없어요")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "더 보기" })).not.toBeInTheDocument();
  });

  it("첫 조회 실패 → '다시 시도'로 다시 조회", async () => {
    vi.mocked(manageApi.fetchPaymentHistory)
      .mockRejectedValueOnce(new ApiError("internal_error", "결제 내역을 불러오지 못했어요.", 500))
      .mockResolvedValueOnce({ items: [PAYMENT], nextCursor: null });
    renderApp(["/billing/payments"]);
    expect(await screen.findByRole("alert")).toHaveTextContent("결제 내역을 불러오지 못했어요.");
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(await screen.findByRole("table", { name: "결제 내역·청구서" })).toBeInTheDocument();
  });
});

describe("결제 Phase 3-1 — 설정 행(BILL-10C/10D)", () => {
  it("10C 토스 구독 중: 플랜 요약 + 구독 신청 및 관리·결제 내역·청구서·결제 카드 변경(토스 창 바로)", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE);
    const router = renderApp(["/settings"]);

    const manage = await screen.findByRole("link", { name: "구독 신청 및 관리 Basic" });
    expect(manage).toHaveAttribute("href", "/billing/manage");
    expect(screen.getByText("다음 결제일 2027년 1월 30일")).toBeInTheDocument();
    // 결제 내역·청구서 값 "다음 결제일 YYYY.MM.DD"(Figma 10C `507:3368`, 오너 2026-12-09 DN-9 해제) — 요약과 같은 서버 날짜.
    expect(screen.getByRole("link", { name: "결제 내역·청구서 다음 결제일 2027.01.30" })).toHaveAttribute("href", "/billing/payments");
    // 헤더는 로고 + "‹ 마이페이지" 한 행, 탭 없음(BILL-10C, DN-1 해제). 플랜 요약은 Basic 상자.
    expect(within(screen.getByRole("banner")).getByRole("link", { name: "마이페이지" })).toHaveAttribute("href", "/mypage");
    expect(screen.queryByRole("button", { name: "마이페이지" })).not.toBeInTheDocument();
    expect(screen.getByText("다음 결제일 2027년 1월 30일").parentElement).toHaveAttribute("data-tone", "basic");
    expect(screen.queryByText("없음")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^구독 신청 Basic 월/ })).not.toBeInTheDocument();

    const cardRow = screen.getByRole("button", { name: "결제 카드 변경 신한 ****1234" });
    fireEvent.click(cardRow);
    fireEvent.click(cardRow);
    await waitFor(() => expect(requestBillingAuth).toHaveBeenCalledTimes(1));
    expect(manageApi.startCardChange).toHaveBeenCalledTimes(1);
    expect(router.state.location.pathname).toBe("/settings");
  });

  it("10D 해지 예약: 'Basic(해지 예약)'·'M월 D일까지 이용 가능', '해지 취소' → /billing/manage", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(CANCEL_SCHEDULED);
    vi.mocked(fetchBillingStatus).mockResolvedValue(
      statusOf({ subscription: { provider: "toss", status: "cancel_scheduled", currentPeriodEnd: "2027-01-29T15:00:00.000Z" } }),
    );
    const router = renderApp(["/settings"]);

    expect(await screen.findByText("1월 29일까지 이용 가능")).toBeInTheDocument();
    expect(screen.getByText("Basic(해지 예약)")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "구독 관리" })).toHaveAttribute("href", "/billing/manage");
    // 해지 예약은 다음 결제가 없으므로 값 없음.
    expect(screen.getByRole("link", { name: "결제 내역·청구서" })).toBeInTheDocument();
    expect(screen.queryByText(/다음 결제일/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "결제 카드 변경 신한 ****1234" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("link", { name: "해지 취소 구독 계속하기" }));
    expect(await screen.findByRole("heading", { level: 1, name: "구독 결제" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/billing/manage");
    expect(manageApi.undoCancelSubscription).not.toHaveBeenCalled();
  });

  it("결제 실패(past_due)는 결제 내역·청구서에 다음 결제일을 보이지 않는다(서버가 날짜를 줘도)", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(
      subscriptionOf({ status: "past_due", notice: "결제가 완료되지 않았어요." }),
    );
    renderApp(["/settings"]);
    expect(await screen.findByText("결제가 완료되지 않았어요.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "결제 내역·청구서" })).toHaveAttribute("href", "/billing/payments");
    expect(screen.queryByText(/다음 결제일/)).not.toBeInTheDocument();
  });

  it("다음 결제일이 잘못된 형식이면 결제 내역·청구서는 값 없이 그대로", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(subscriptionOf({ nextBillingDate: "2027/01/30" }));
    renderApp(["/settings"]);
    expect(await screen.findByRole("link", { name: "결제 내역·청구서" })).toHaveAttribute("href", "/billing/payments");
    expect(screen.queryByText(/^다음 결제일 \d{4}\.\d{2}\.\d{2}$/)).not.toBeInTheDocument();
  });

  it("구독 이력 없음(10B): 3-1 관리 행 없이 결제 내역·결제 카드 변경은 값 '없음' 정적 행", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(EMPTY);
    vi.mocked(fetchBillingStatus).mockResolvedValue(
      statusOf({ entitlement: "expired", subscription: null, notice: { kind: "expired", message: "무료 체험이 종료되었어요." }, checkoutAvailable: false }),
    );
    renderApp(["/settings"]);
    expect(await screen.findByText("이용 종료")).toBeInTheDocument();
    await waitFor(() => expect(manageApi.fetchBillingSubscription).toHaveBeenCalled());
    expect(await screen.findAllByText("없음")).toHaveLength(2);
    expect(screen.getByText("결제 내역·청구서").parentElement).toHaveTextContent("결제 내역·청구서 없음");
    expect(screen.getByText("결제 카드 변경").parentElement).toHaveTextContent("결제 카드 변경 없음");
    expect(screen.queryByRole("link", { name: /결제 내역·청구서/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /구독 관리/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /결제 카드 변경/ })).not.toBeInTheDocument();
  });

  it("설정 → 결제 내역·청구서 → '설정'으로 돌아오기", async () => {
    vi.mocked(manageApi.fetchBillingSubscription).mockResolvedValue(ACTIVE);
    vi.mocked(manageApi.fetchPaymentHistory).mockResolvedValue({ items: [PAYMENT], nextCursor: null });
    const router = renderApp(["/settings"]);
    fireEvent.click(await screen.findByRole("link", { name: /^결제 내역·청구서/ }));
    expect(await screen.findByRole("heading", { level: 1, name: "결제 내역·청구서" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "설정" }));
    expect(await screen.findByRole("heading", { level: 1, name: "설정" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/settings");
  });
});
