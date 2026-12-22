/**
 * 풀이 화면 402(`subscription_required`) 결제 유도 팝업 웹 통합 테스트(`.omc/plans/subscription_required_modal.md` §테스트).
 * 실제 `routeConfig` + `createMemoryRouter` + `AuthProvider`를 통과시키고 API 모듈만 mock한다 — 오류 상태 정리와
 * `navigate`가 실제 라우터·가드(`RequireProblemInputGuard`)를 거쳐도 `/camera`로 튕기지 않는지 확인한다.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import type { CheckoutPreviewOpen } from "shared-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../shared/api/ApiError";
import type { SolveStreamEvent } from "../shared/api/solveProblem";
import { createFakeSession } from "../test/supabaseTestUtils";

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
vi.mock("../shared/api/suggestedQuestions", () => ({ getSuggestedQuestions: vi.fn().mockResolvedValue({ questions: [] }) }));
vi.mock("../shared/api/chatMessage", () => ({ sendChatMessage: vi.fn() }));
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
const { solveProblemStream } = await import("../shared/api/solveProblem");
const { fetchBillingStatus } = await import("../shared/api/billingStatus");
const { fetchCheckoutPreview } = await import("../shared/api/billingCheckout");
const { routeConfig } = await import("./routes");

const EXPIRED_MESSAGE = "무료 체험이 종료되었어요. Basic으로 학습을 이어가세요.";
const MODAL_TITLE = "Basic 구독이 필요해요";
const CTA = "월 27,000원으로 시작하기";
const RECOGNIZE_FALLBACK = "사진이나 손글씨가 선명하게";

const OPEN_PREVIEW = {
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
} satisfies CheckoutPreviewOpen;

const RECOGNIZED = {
  problemId: "problem-1",
  recognizedText: "x+1=2",
  recognizedLatex: null,
  createdAt: "2026-12-30T00:00:00.000Z",
};

beforeEach(() => {
  vi.mocked(recognizeProblem).mockReset();
  vi.mocked(solveProblemStream).mockReset();
  vi.mocked(fetchCheckoutPreview).mockReset();
  vi.mocked(fetchCheckoutPreview).mockResolvedValue(OPEN_PREVIEW);
  vi.mocked(fetchBillingStatus).mockResolvedValue({
    entitlement: "expired",
    canUseAi: false,
    freeAccessEndAt: "2026-12-29T15:00:00.000Z",
    trialEndsAt: null,
    openPromoEndAt: "2026-12-29T15:00:00.000Z",
    notice: { kind: "expired", message: EXPIRED_MESSAGE },
    subscription: null,
    serverNow: "2026-12-30T03:00:00.000Z",
    checkoutAvailable: true,
  });
  const ctx = { setTransform: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn(), translate: vi.fn(), drawImage: vi.fn(), fill: vi.fn(), fillStyle: "", globalCompositeOperation: "source-over" };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ctx as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function toBlob(this: HTMLCanvasElement, callback: BlobCallback) {
    callback(new Blob(["x"], { type: "image/jpeg" }));
  });
  vi.mocked(supabase.auth.onAuthStateChange).mockReturnValue({ data: { subscription: { id: "s", callback: () => {}, unsubscribe: vi.fn() } } });
  vi.mocked(supabase.auth.getSession).mockResolvedValue({
    data: { session: createFakeSession({ user_metadata: { nickname: "새싹", grade: "M2" } }) },
    error: null,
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
});

function renderApp() {
  const router = createMemoryRouter(routeConfig, { initialEntries: ["/solve/pencilcanvas"] });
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
  fireEvent.pointerDown(canvas, { pointerId: 1, pointerType: "pen", clientX: 10, clientY: 10, pressure: 0.5, button: 0, buttons: 1 });
  fireEvent.pointerMove(canvas, { pointerId: 1, pointerType: "pen", clientX: 30, clientY: 40, pressure: 0.5, buttons: 1 });
  fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: "pen", clientX: 30, clientY: 40 });
}

// 스트림을 열기 전 응답 오류(`!response.ok` → ApiError)로 끝나는 solve.
async function* failsBeforeOpen(error: Error): AsyncGenerator<SolveStreamEvent> {
  await Promise.resolve();
  if (error.message !== "") throw error;
  yield* [];
}

describe("풀이 화면 402 결제 유도 팝업 — 통합", () => {
  it("pencilcanvas 인식 402 → 팝업(기존 인식 실패 문구 없음) → CTA → /billing/subscribe 렌더(/camera로 튕기지 않음)", async () => {
    vi.mocked(recognizeProblem).mockRejectedValue(new ApiError("subscription_required", EXPIRED_MESSAGE, 402));
    const { router, container } = renderApp();
    await writeProblem(container);

    fireEvent.click(screen.getByRole("button", { name: "문제 인식하기" }));
    expect(await screen.findByRole("dialog", { name: MODAL_TITLE })).toBeInTheDocument();
    expect(screen.queryByText(new RegExp(RECOGNIZE_FALLBACK))).toBeNull();
    expect(screen.queryByText("문제를 인식하지 못했습니다")).toBeNull();

    fireEvent.click(await screen.findByRole("button", { name: CTA }));
    expect(await screen.findByRole("heading", { level: 3, name: "Basic 구독 신청" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/billing/subscribe");
  });

  it("결제 닫힘 → CTA·InfoRows 없음, X로 닫으면 INPUT 단계와 필기가 그대로", async () => {
    vi.mocked(fetchCheckoutPreview).mockResolvedValue({ available: false });
    vi.mocked(recognizeProblem).mockRejectedValue(new ApiError("subscription_required", EXPIRED_MESSAGE, 402));
    const { router, container } = renderApp();
    await writeProblem(container);

    fireEvent.click(screen.getByRole("button", { name: "문제 인식하기" }));
    await screen.findByRole("dialog", { name: MODAL_TITLE });
    expect(screen.queryByRole("button", { name: CTA })).toBeNull();
    expect(screen.queryByText("플랜")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: MODAL_TITLE })).toBeNull());
    expect(router.state.location.pathname).toBe("/solve/pencilcanvas");
    // 필기가 남아 있어 "문제 인식하기"가 다시 활성이다(INPUT 유지).
    expect(screen.getByRole("button", { name: "문제 인식하기" })).not.toBeDisabled();
  });

  it("landscape: 아직 못 풀겠어요 → solve 402(스트림 열기 전) → 팝업 → CTA → /billing/subscribe, 가드 경쟁 없음", async () => {
    vi.mocked(recognizeProblem).mockResolvedValue(RECOGNIZED);
    vi.mocked(solveProblemStream).mockImplementation(() =>
      failsBeforeOpen(new ApiError("subscription_required", EXPIRED_MESSAGE, 402)),
    );
    const { router, container } = renderApp();
    await writeProblem(container);

    fireEvent.click(screen.getByRole("button", { name: "문제 인식하기" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "아직 못 풀겠어요" })).not.toBeDisabled());
    fireEvent.click(screen.getByRole("button", { name: "아직 못 풀겠어요" }));

    expect(await screen.findByRole("dialog", { name: MODAL_TITLE })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/solve/landscape");
    expect(screen.queryByText("풀이를 만들지 못했습니다")).toBeNull();

    fireEvent.click(await screen.findByRole("button", { name: CTA }));
    expect(await screen.findByRole("heading", { level: 3, name: "Basic 구독 신청" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/billing/subscribe");
  });

  it("회귀: provider_error는 기존 인식 실패 문구, rate_limited는 기존 제목 + 서버 문구(결제 팝업 없음)", async () => {
    vi.mocked(recognizeProblem).mockRejectedValueOnce(new ApiError("provider_error", "AI 공급자 오류", 502));
    const { container } = renderApp();
    await writeProblem(container);

    fireEvent.click(screen.getByRole("button", { name: "문제 인식하기" }));
    expect(await screen.findByText("문제를 인식하지 못했습니다")).toBeInTheDocument();
    expect(screen.getByText(new RegExp(RECOGNIZE_FALLBACK))).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: MODAL_TITLE })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "확인" }));
    await waitFor(() => expect(screen.queryByText("문제를 인식하지 못했습니다")).toBeNull());

    vi.mocked(recognizeProblem).mockRejectedValueOnce(new ApiError("rate_limited", "요청이 너무 많아요. 잠시 후 다시 시도해 주세요.", 429));
    fireEvent.click(screen.getByRole("button", { name: "문제 인식하기" }));
    expect(await screen.findByText("문제를 인식하지 못했습니다")).toBeInTheDocument();
    expect(screen.getByText("요청이 너무 많아요. 잠시 후 다시 시도해 주세요.")).toBeInTheDocument();
    expect(screen.queryByText(new RegExp(RECOGNIZE_FALLBACK))).toBeNull();
    expect(screen.queryByRole("dialog", { name: MODAL_TITLE })).toBeNull();
  });
});
