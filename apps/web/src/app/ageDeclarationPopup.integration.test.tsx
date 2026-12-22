/**
 * 결제 유도 팝업 CTA → 풀이 화면 위 연령 확인 팝업 웹 통합 테스트(`.omc/plans/age_declaration_popup.md` §테스트).
 * 실제 `routeConfig` + `createMemoryRouter` + `AuthProvider`를 통과시키고 API 모듈만 mock한다. 미리보기는 상태가 있어
 * 연령 저장 뒤 `/billing/subscribe`가 서버 판정대로 결제·보호자 입력 단계를 고르는지 확인한다.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import type { AgeDeclaration, CheckoutPreviewOpen } from "shared-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../shared/api/ApiError";
import type { SolveStreamEvent } from "../shared/api/solveProblem";
import { expectBackgroundInert, expectNoInert } from "../test/expectBackgroundInert";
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
const { fetchCheckoutPreview, postAgeDeclaration } = await import("../shared/api/billingCheckout");
const { routeConfig } = await import("./routes");

const EXPIRED_MESSAGE = "무료 체험이 종료되었어요. Basic으로 학습을 이어가세요.";
const MODAL_TITLE = "Basic 구독이 필요해요";
const CTA = "월 27,000원으로 시작하기";
const AGE_TITLE = "구독을 시작하기 전에 나이를 확인할게요";
const AGE_DESCRIPTION = "만 19세 미만은 지금 결제할 수 없어요. 만 19세 미만으로 고르면 나중에 바꿀 수 없어요.";
const MINOR_TITLE = "만 19세 미만은 지금 구독할 수 없어요";
const MINOR_DESCRIPTION = "보호자 본인확인 절차가 준비되면 보호자 동의를 받아 결제할 수 있어요.";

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

/**
 * 상태 있는 가짜 미리보기 — `postAgeDeclaration` 값에 따라 `fetchCheckoutPreview`의 blocker가 바뀐다(서버 판정 흉내).
 * 미신고 → `age_declaration_required`, 19+ → null(결제), 미만 → `guardian_verification_unavailable`(보호자 본인확인 절차 전 결제 불가,
 * 약관 v1.2 제6조의8 제2항 — 운영 서버 기본값).
 */
function stubStatefulPreview(initial: AgeDeclaration | null): void {
  let declared: AgeDeclaration | null = initial;
  vi.mocked(fetchCheckoutPreview).mockImplementation(() =>
    Promise.resolve<CheckoutPreviewOpen>({
      ...OPEN_PREVIEW,
      ageDeclaration: declared,
      blocker:
        declared === null
          ? "age_declaration_required"
          : declared === "minor_under_19"
            ? "guardian_verification_unavailable"
            : null,
    }),
  );
  vi.mocked(postAgeDeclaration).mockImplementation((declaration) => {
    declared = declaration;
    return Promise.resolve({ declaration, declaredAt: "2026-12-30T03:00:00.000Z" });
  });
}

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
  vi.mocked(postAgeDeclaration).mockReset();
  stubStatefulPreview(null);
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

async function openPaywallOnPencilcanvas(): Promise<ReturnType<typeof renderApp>> {
  vi.mocked(recognizeProblem).mockRejectedValue(new ApiError("subscription_required", EXPIRED_MESSAGE, 402));
  const app = renderApp();
  await writeProblem(app.container);
  fireEvent.click(screen.getByRole("button", { name: "문제 인식하기" }));
  expect(await screen.findByRole("dialog", { name: MODAL_TITLE })).toBeInTheDocument();
  return app;
}

// 스트림을 열기 전 응답 오류(`!response.ok` → ApiError)로 끝나는 solve.
async function* failsBeforeOpen(error: Error): AsyncGenerator<SolveStreamEvent> {
  await Promise.resolve();
  if (error.message !== "") throw error;
  yield* [];
}

describe("결제 유도 팝업 → 연령 확인 팝업 — 통합", () => {
  it("pencilcanvas 402 → CTA → 연령 팝업(경로 유지) → 19+ → /billing/subscribe 결제 단계", async () => {
    const { router } = await openPaywallOnPencilcanvas();

    fireEvent.click(await screen.findByRole("button", { name: CTA }));
    expect(await screen.findByRole("dialog", { name: AGE_TITLE })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/solve/pencilcanvas");

    fireEvent.click(screen.getByRole("radio", { name: /만 19세 이상이에요/ }));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));

    expect(await screen.findByRole("heading", { level: 3, name: "Basic 구독 신청" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/billing/subscribe");
    expect(postAgeDeclaration).toHaveBeenCalledTimes(1);
    expect(postAgeDeclaration).toHaveBeenCalledWith("adult_19_plus");
  });

  it("미만 → /billing/subscribe 결제 불가 안내(보호자 입력 없음) → '마이페이지로'", async () => {
    const { router } = await openPaywallOnPencilcanvas();

    fireEvent.click(await screen.findByRole("button", { name: CTA }));
    const dialog = await screen.findByRole("dialog", { name: AGE_TITLE });
    expect(dialog).toHaveAccessibleDescription(AGE_DESCRIPTION);
    expect(screen.getByRole("radio", { name: /만 19세 미만이에요/ })).toHaveAccessibleName("만 19세 미만이에요 지금은 결제할 수 없어요");
    fireEvent.click(screen.getByRole("radio", { name: /만 19세 미만이에요/ }));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));

    expect(await screen.findByRole("heading", { level: 1, name: MINOR_TITLE })).toBeInTheDocument();
    expect(screen.getByText(MINOR_DESCRIPTION)).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/billing/subscribe");
    expect(postAgeDeclaration).toHaveBeenCalledWith("minor_under_19");
    expect(screen.queryByRole("heading", { name: "보호자 동의를 요청해 주세요" })).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "마이페이지로" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/mypage"));
  });

  it("이미 미성년으로 신고한 사용자: 결제 유도 팝업은 CTA 없는 형태(신청 화면으로 보내지 않음)", async () => {
    stubStatefulPreview("minor_under_19");
    const { router } = await openPaywallOnPencilcanvas();

    await waitFor(() => expect(fetchCheckoutPreview).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: CTA })).toBeNull();
    expect(screen.queryByText("플랜")).toBeNull();
    expect(router.state.location.pathname).toBe("/solve/pencilcanvas");
  });

  it("이미 미성년으로 신고한 사용자가 /billing/subscribe 직접 진입 → 결제 불가 안내, 보호자 입력·결제 UI 없음", async () => {
    stubStatefulPreview("minor_under_19");
    const router = createMemoryRouter(routeConfig, { initialEntries: ["/billing/subscribe"] });
    render(
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>,
    );

    expect(await screen.findByRole("heading", { level: 1, name: MINOR_TITLE })).toBeInTheDocument();
    expect(screen.getByText(MINOR_DESCRIPTION)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "보호자 동의를 요청해 주세요" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Basic 구독 신청" })).toBeNull();
    expect(screen.queryByRole("radio")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "마이페이지로" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/mypage"));
  });

  it("이미 신고(19+) → 연령 팝업 없이 바로 /billing/subscribe, POST 없음", async () => {
    stubStatefulPreview("adult_19_plus");
    const { router } = await openPaywallOnPencilcanvas();

    fireEvent.click(await screen.findByRole("button", { name: CTA }));
    expect(await screen.findByRole("heading", { level: 3, name: "Basic 구독 신청" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/billing/subscribe");
    expect(screen.queryByRole("dialog", { name: AGE_TITLE })).toBeNull();
    expect(postAgeDeclaration).not.toHaveBeenCalled();
  });

  it("landscape solve 402 → CTA → 연령 → 19+ → /billing/subscribe(/camera로 튕기지 않음)", async () => {
    vi.mocked(recognizeProblem).mockResolvedValue(RECOGNIZED);
    vi.mocked(solveProblemStream).mockImplementation(() =>
      failsBeforeOpen(new ApiError("subscription_required", EXPIRED_MESSAGE, 402)),
    );
    const { router, container } = renderApp();
    await writeProblem(container);

    fireEvent.click(screen.getByRole("button", { name: "문제 인식하기" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "아직 못 풀겠어요" })).not.toBeDisabled());
    fireEvent.click(screen.getByRole("button", { name: "아직 못 풀겠어요" }));
    await screen.findByRole("dialog", { name: MODAL_TITLE });

    fireEvent.click(await screen.findByRole("button", { name: CTA }));
    expect(await screen.findByRole("dialog", { name: AGE_TITLE })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/solve/landscape");

    fireEvent.click(screen.getByRole("radio", { name: /만 19세 이상이에요/ }));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));

    expect(await screen.findByRole("heading", { level: 3, name: "Basic 구독 신청" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/billing/subscribe");
    expect(router.state.location.pathname).not.toBe("/camera");
  });

  it("저장 실패 → 팝업 안 오류 문구, 경로·팝업 유지", async () => {
    vi.mocked(postAgeDeclaration).mockRejectedValue(new ApiError("internal_error", "잠시 후 다시 시도해 주세요.", 500));
    const { router } = await openPaywallOnPencilcanvas();

    fireEvent.click(await screen.findByRole("button", { name: CTA }));
    const dialog = await screen.findByRole("dialog", { name: AGE_TITLE });
    fireEvent.click(screen.getByRole("radio", { name: /만 19세 이상이에요/ }));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("잠시 후 다시 시도해 주세요.");
    expect(dialog).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/solve/pencilcanvas");
    expect(screen.getByRole("button", { name: "다음" })).not.toBeDisabled();
  });

  it("연령 팝업 X → 팝업 전체 닫힘, INPUT 단계와 필기가 그대로", async () => {
    const { router } = await openPaywallOnPencilcanvas();

    fireEvent.click(await screen.findByRole("button", { name: CTA }));
    await screen.findByRole("dialog", { name: AGE_TITLE });
    fireEvent.click(screen.getByRole("button", { name: "닫기" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(router.state.location.pathname).toBe("/solve/pencilcanvas");
    expect(screen.getByRole("button", { name: "문제 인식하기" })).not.toBeDisabled();
    expect(postAgeDeclaration).not.toHaveBeenCalled();
  });

  it("배경 inert(N-5): 결제 유도 팝업·연령 팝업 동안 배경이 inert, 연령 X로 닫으면 해제되고 인식 버튼으로 포커스 복귀·필기 유지", async () => {
    vi.mocked(recognizeProblem).mockRejectedValue(new ApiError("subscription_required", EXPIRED_MESSAGE, 402));
    const { router, container } = renderApp();
    await writeProblem(container);
    const canvas = container.querySelector("canvas");
    const recognizeButton = screen.getByRole("button", { name: "문제 인식하기" });
    expectNoInert();

    recognizeButton.focus();
    fireEvent.click(recognizeButton);
    await screen.findByRole("dialog", { name: MODAL_TITLE });
    expectBackgroundInert();
    expect(recognizeButton.closest("[inert]")).not.toBeNull();

    fireEvent.click(await screen.findByRole("button", { name: CTA }));
    await screen.findByRole("dialog", { name: AGE_TITLE });
    expectBackgroundInert();
    expect(screen.getByRole("button", { name: "닫기" })).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expectNoInert();
    expect(router.state.location.pathname).toBe("/solve/pencilcanvas");
    // 같은 캔버스가 그대로 남아 있고(재마운트 없음) 필기가 있어 인식 버튼이 활성이다(INPUT 단계 유지).
    expect(container.querySelector("canvas")).toBe(canvas);
    expect(screen.getByRole("button", { name: "문제 인식하기" })).toBe(recognizeButton);
    expect(recognizeButton).not.toBeDisabled();
    expect(recognizeButton).toHaveFocus();
  });
});
