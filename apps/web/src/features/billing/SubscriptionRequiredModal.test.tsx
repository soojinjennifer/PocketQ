import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import type { CheckoutPreviewOpen, CreditCheckoutPreviewOpen, CreditCheckoutPreviewResponse } from "shared-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../shared/api/billingCheckout", () => ({ fetchCheckoutPreview: vi.fn(), postAgeDeclaration: vi.fn() }));
vi.mock("../../shared/api/billingCredits", () => ({ fetchCreditCheckoutPreview: vi.fn() }));

const { fetchCheckoutPreview, postAgeDeclaration } = await import("../../shared/api/billingCheckout");
const { fetchCreditCheckoutPreview } = await import("../../shared/api/billingCredits");
const { SubscriptionRequiredModal, SUBSCRIPTION_PREVIEW_WAIT_MS } = await import("./SubscriptionRequiredModal");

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

const CREDIT_PREVIEW: CreditCheckoutPreviewOpen = {
  available: true,
  blocker: null,
  ageDeclaration: "adult_19_plus",
  balance: { balance: 5, paidBalance: 5, bonusBalance: 0, problems: 0 },
  creditsPerProblem: 10,
  wonPerCredit: 100,
  packs: [{ id: "credit_10000", name: "충전권 10,000원", amount: 10000, credits: 100, bonusCredits: 0, totalCredits: 100, problems: 10 }],
  notices: [],
  creditRefundNotice: "환불",
  refundPolicyUrl: "/terms",
  noChargeNotice: null,
  termsVersion: "t",
  refundPolicyVersion: "r",
  pricingVersion: "p",
};

const CTA = "월 27,000원으로 시작하기";
const PLAN_CHOICE_TITLE = "계속 풀려면 이용 방법을 골라 주세요";
const EXHAUSTED_TITLE = "크레딧이 부족해요";

function CreditChargeProbe() {
  const location = useLocation();
  return <p>충전 화면 {`${location.pathname}${location.search}`}</p>;
}

function renderModal(onDismiss = vi.fn(), { creditsExhausted = false }: { creditsExhausted?: boolean } = {}) {
  render(
    <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
      <Routes>
        <Route
          path="/solve/pencilcanvas"
          element={<SubscriptionRequiredModal onDismiss={onDismiss} creditsExhausted={creditsExhausted} />}
        />
        <Route path="/billing/subscribe" element={<p>구독 신청 화면</p>} />
        <Route path="/billing/credits" element={<CreditChargeProbe />} />
      </Routes>
    </MemoryRouter>,
  );
  return onDismiss;
}

const AGE_TITLE = "구독을 시작하기 전에 나이를 확인할게요";

beforeEach(() => {
  vi.mocked(fetchCheckoutPreview).mockReset();
  vi.mocked(postAgeDeclaration).mockReset();
  vi.mocked(fetchCreditCheckoutPreview).mockReset();
  // 기존 BILL-2 테스트는 크레딧 스위치 꺼짐(`available: false`) 기준이다.
  vi.mocked(fetchCreditCheckoutPreview).mockResolvedValue({ available: false });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("SubscriptionRequiredModal", () => {
  it("결제 열림: 제목·부제·InfoRows 3행·CTA·하단 안내, role=dialog·aria-modal·제목 연결, 처음 포커스는 닫기", async () => {
    vi.mocked(fetchCheckoutPreview).mockResolvedValue(OPEN_PREVIEW);
    renderModal();

    const dialog = await screen.findByRole("dialog", { name: "Basic 구독이 필요해요" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAccessibleDescription("Basic으로 학습을 이어가세요.");
    expect(screen.getByRole("heading", { level: 2, name: "Basic 구독이 필요해요" })).toBeInTheDocument();
    expect(screen.getByText("플랜").nextElementSibling).toHaveTextContent("Basic");
    expect(screen.getByText("요금").nextElementSibling).toHaveTextContent("월 27,000원");
    expect(screen.getByText("결제 방식").nextElementSibling).toHaveTextContent("매월 자동결제");
    expect(screen.getByRole("button", { name: CTA })).toBeInTheDocument();
    expect(screen.getByText(/지금까지의 풀이 기록은 계속 볼 수 있어요/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "닫기" })).toHaveFocus();
  });

  it("결제 열림: Figma 순서대로 InfoRows → 하단 안내 → CTA(맨 아래)", async () => {
    vi.mocked(fetchCheckoutPreview).mockResolvedValue(OPEN_PREVIEW);
    renderModal();

    const cta = await screen.findByRole("button", { name: CTA });
    const notice = screen.getByText(/지금까지의 풀이 기록은 계속 볼 수 있어요/);
    const planLabel = screen.getByText("플랜");
    const follows = (a: Node, b: Node) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(follows(planLabel, notice)).toBe(true);
    expect(follows(notice, cta)).toBe(true);
  });

  it("CTA → /billing/subscribe로 이동하고 onDismiss는 부르지 않는다", async () => {
    vi.mocked(fetchCheckoutPreview).mockResolvedValue(OPEN_PREVIEW);
    const onDismiss = renderModal();

    fireEvent.click(await screen.findByRole("button", { name: CTA }));
    expect(await screen.findByText("구독 신청 화면")).toBeInTheDocument();
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("결제 닫힘: CTA·InfoRows 없이 닫기만, X와 Escape로 onDismiss", async () => {
    vi.mocked(fetchCheckoutPreview).mockResolvedValue({ available: false });
    const onDismiss = renderModal();

    await screen.findByRole("dialog", { name: "Basic 구독이 필요해요" });
    expect(screen.queryByRole("button", { name: CTA })).not.toBeInTheDocument();
    expect(screen.queryByText("플랜")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "닫기" })).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onDismiss).toHaveBeenCalledTimes(2);
  });

  it("만 19세 미만 결제 불가(guardian_verification_unavailable): CTA·InfoRows 없는 닫힘 형태, 이동하지 않는다", async () => {
    vi.mocked(fetchCheckoutPreview).mockResolvedValue({
      ...OPEN_PREVIEW,
      blocker: "guardian_verification_unavailable",
      ageDeclaration: "minor_under_19",
    });
    renderModal();

    await screen.findByRole("dialog", { name: "Basic 구독이 필요해요" });
    expect(screen.queryByRole("button", { name: CTA })).not.toBeInTheDocument();
    expect(screen.queryByText("플랜")).not.toBeInTheDocument();
    expect(screen.getByText(/지금까지의 풀이 기록은 계속 볼 수 있어요/)).toBeInTheDocument();
    expect(screen.queryByText("구독 신청 화면")).not.toBeInTheDocument();
    expect(screen.getByText(/만 19세 미만은 보호자 본인확인 절차가 준비되면/)).toBeInTheDocument();
  });

  it("미리보기 오류: 닫힘 형태", async () => {
    vi.mocked(fetchCheckoutPreview).mockRejectedValue(new Error("boom"));
    renderModal();

    await screen.findByRole("dialog", { name: "Basic 구독이 필요해요" });
    expect(screen.queryByRole("button", { name: CTA })).not.toBeInTheDocument();
    expect(screen.queryByText(/만 19세 미만은 보호자 본인확인 절차가 준비되면/)).not.toBeInTheDocument();
  });

  it("미리보기 대기: 3초 전에는 아무것도 없고, 3초가 지나면 닫힘 형태 — 늦게 온 열림 응답으로 바뀌지 않는다", async () => {
    vi.useFakeTimers();
    let resolvePreview: (value: CheckoutPreviewOpen) => void = () => {};
    vi.mocked(fetchCheckoutPreview).mockReturnValue(
      new Promise<CheckoutPreviewOpen>((resolve) => {
        resolvePreview = resolve;
      }),
    );
    renderModal();

    act(() => {
      vi.advanceTimersByTime(SUBSCRIPTION_PREVIEW_WAIT_MS - 1);
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByRole("dialog", { name: "Basic 구독이 필요해요" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: CTA })).not.toBeInTheDocument();

    await act(async () => {
      resolvePreview(OPEN_PREVIEW);
      await Promise.resolve();
    });
    expect(screen.queryByRole("button", { name: CTA })).not.toBeInTheDocument();
  });

  it("배경(오버레이) 클릭으로는 닫히지 않는다", async () => {
    vi.mocked(fetchCheckoutPreview).mockResolvedValue({ available: false });
    const onDismiss = renderModal();

    const dialog = await screen.findByRole("dialog", { name: "Basic 구독이 필요해요" });
    fireEvent.click(dialog.parentElement as HTMLElement);
    expect(onDismiss).not.toHaveBeenCalled();
  });

  describe("연령 확인 단계", () => {
    it("연령 미신고(age_declaration_required) → CTA는 이동하지 않고 연령 팝업으로 바꾸며 포커스는 새 X", async () => {
      vi.mocked(fetchCheckoutPreview).mockResolvedValue({
        ...OPEN_PREVIEW,
        blocker: "age_declaration_required",
        ageDeclaration: null,
      });
      const onDismiss = renderModal();

      fireEvent.click(await screen.findByRole("button", { name: CTA }));
      expect(screen.getByRole("dialog", { name: AGE_TITLE })).toBeInTheDocument();
      expect(screen.queryByRole("dialog", { name: "Basic 구독이 필요해요" })).toBeNull();
      expect(screen.queryByText("구독 신청 화면")).toBeNull();
      expect(screen.getByRole("button", { name: "닫기" })).toHaveFocus();
      expect(onDismiss).not.toHaveBeenCalled();
    });

    it("연령 단계의 X와 Escape → onDismiss(팝업 전체 닫기)", async () => {
      vi.mocked(fetchCheckoutPreview).mockResolvedValue({
        ...OPEN_PREVIEW,
        blocker: "age_declaration_required",
        ageDeclaration: null,
      });
      const onDismiss = renderModal();

      fireEvent.click(await screen.findByRole("button", { name: CTA }));
      fireEvent.click(screen.getByRole("button", { name: "닫기" }));
      fireEvent.keyDown(document, { key: "Escape" });
      expect(onDismiss).toHaveBeenCalledTimes(2);
      expect(postAgeDeclaration).not.toHaveBeenCalled();
    });

    it.each([
      ["blocker 없음", null],
      ["보호자 동의 필요", "guardian_consent_required"],
      ["이미 구독", "already_subscribed"],
    ] as const)("%s → CTA는 연령 팝업 없이 바로 이동, POST 없음", async (_label, blocker) => {
      vi.mocked(fetchCheckoutPreview).mockResolvedValue({ ...OPEN_PREVIEW, blocker });
      renderModal();

      fireEvent.click(await screen.findByRole("button", { name: CTA }));
      expect(await screen.findByText("구독 신청 화면")).toBeInTheDocument();
      expect(screen.queryByRole("dialog", { name: AGE_TITLE })).toBeNull();
      expect(postAgeDeclaration).not.toHaveBeenCalled();
    });
  });

  describe("크레딧 형태(BILL-12A·12D)", () => {
    it("크레딧 충전 열림 + 무료 이용 종료 → 12A: 충전하기는 /billing/credits?returnTo=/solve/pencilcanvas, onDismiss 없음", async () => {
      vi.mocked(fetchCheckoutPreview).mockResolvedValue(OPEN_PREVIEW);
      vi.mocked(fetchCreditCheckoutPreview).mockResolvedValue(CREDIT_PREVIEW);
      const onDismiss = renderModal();

      await screen.findByRole("dialog", { name: PLAN_CHOICE_TITLE });
      expect(screen.queryByRole("dialog", { name: "Basic 구독이 필요해요" })).toBeNull();
      expect(screen.getByRole("button", { name: "닫기" })).toHaveFocus();
      fireEvent.click(screen.getByRole("button", { name: "충전하기" }));
      expect(await screen.findByText("충전 화면 /billing/credits?returnTo=/solve/pencilcanvas")).toBeInTheDocument();
      expect(onDismiss).not.toHaveBeenCalled();
    });

    it("12A Basic → /billing/subscribe, 연령 미신고면 연령 단계", async () => {
      vi.mocked(fetchCheckoutPreview).mockResolvedValue({ ...OPEN_PREVIEW, blocker: "age_declaration_required", ageDeclaration: null });
      vi.mocked(fetchCreditCheckoutPreview).mockResolvedValue(CREDIT_PREVIEW);
      renderModal();

      fireEvent.click(await screen.findByRole("button", { name: "Basic으로 시작하기" }));
      expect(screen.getByRole("dialog", { name: AGE_TITLE })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "닫기" })).toHaveFocus();
    });

    it("12A-b: Basic 닫힘이면 크레딧 카드만", async () => {
      vi.mocked(fetchCheckoutPreview).mockResolvedValue({ available: false });
      vi.mocked(fetchCreditCheckoutPreview).mockResolvedValue(CREDIT_PREVIEW);
      renderModal();

      await screen.findByRole("dialog", { name: PLAN_CHOICE_TITLE });
      expect(screen.queryByRole("button", { name: "Basic으로 시작하기" })).toBeNull();
      expect(screen.getByRole("button", { name: "충전하기" })).toBeInTheDocument();
    });

    it("크레딧 부족 → 12D(서버 잔액·문제당 크레딧), Basic → /billing/subscribe", async () => {
      vi.mocked(fetchCheckoutPreview).mockResolvedValue(OPEN_PREVIEW);
      vi.mocked(fetchCreditCheckoutPreview).mockResolvedValue(CREDIT_PREVIEW);
      renderModal(vi.fn(), { creditsExhausted: true });

      const dialog = await screen.findByRole("dialog", { name: EXHAUSTED_TITLE });
      expect(dialog).toHaveAccessibleDescription("이미 푼 문제와 학습 기록은 계속 볼 수 있어요.");
      expect(screen.getByText("남은 크레딧").nextElementSibling).toHaveTextContent("5크레딧");
      expect(screen.getByText("문제 1개").nextElementSibling).toHaveTextContent("10크레딧");
      expect(screen.getByRole("button", { name: "충전하기" })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Basic으로 시작하기" }));
      expect(await screen.findByText("구독 신청 화면")).toBeInTheDocument();
    });

    it("크레딧 부족 + 크레딧 미리보기 오류: 충전하기는 남고(12B가 다시 확인) 잔액 행은 없다", async () => {
      vi.mocked(fetchCheckoutPreview).mockResolvedValue({ available: false });
      vi.mocked(fetchCreditCheckoutPreview).mockRejectedValue(new Error("boom"));
      renderModal(vi.fn(), { creditsExhausted: true });

      await screen.findByRole("dialog", { name: EXHAUSTED_TITLE });
      expect(screen.queryByText("남은 크레딧")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "충전하기" }));
      expect(await screen.findByText("충전 화면 /billing/credits?returnTo=/solve/pencilcanvas")).toBeInTheDocument();
    });

    it("크레딧 부족 + 크레딧 명시적 닫힘 + Basic 닫힘: X만", async () => {
      vi.mocked(fetchCheckoutPreview).mockResolvedValue({ available: false });
      vi.mocked(fetchCreditCheckoutPreview).mockResolvedValue({ available: false });
      renderModal(vi.fn(), { creditsExhausted: true });

      await screen.findByRole("dialog", { name: EXHAUSTED_TITLE });
      expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual(["닫기"]);
    });

    it("두 미리보기를 모두 기다린다 — 구독만 먼저 와도 그리지 않고, 크레딧이 오면 12A로 한 번 정한다", async () => {
      vi.mocked(fetchCheckoutPreview).mockResolvedValue(OPEN_PREVIEW);
      let resolveCredit: (value: CreditCheckoutPreviewResponse) => void = () => {};
      vi.mocked(fetchCreditCheckoutPreview).mockReturnValue(
        new Promise<CreditCheckoutPreviewResponse>((resolve) => {
          resolveCredit = resolve;
        }),
      );
      renderModal();

      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      await act(async () => {
        resolveCredit(CREDIT_PREVIEW);
        await Promise.resolve();
      });
      expect(await screen.findByRole("dialog", { name: PLAN_CHOICE_TITLE })).toBeInTheDocument();
    });

    it("크레딧 미리보기가 3초 안에 안 오면 BILL-2로 정하고, 늦게 온 크레딧 응답으로 바뀌지 않는다", async () => {
      vi.useFakeTimers();
      vi.mocked(fetchCheckoutPreview).mockResolvedValue(OPEN_PREVIEW);
      let resolveCredit: (value: CreditCheckoutPreviewResponse) => void = () => {};
      vi.mocked(fetchCreditCheckoutPreview).mockReturnValue(
        new Promise<CreditCheckoutPreviewResponse>((resolve) => {
          resolveCredit = resolve;
        }),
      );
      renderModal();

      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(SUBSCRIPTION_PREVIEW_WAIT_MS);
      });
      expect(screen.getByRole("dialog", { name: "Basic 구독이 필요해요" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: CTA })).toBeInTheDocument();

      await act(async () => {
        resolveCredit(CREDIT_PREVIEW);
        await Promise.resolve();
      });
      expect(screen.getByRole("dialog", { name: "Basic 구독이 필요해요" })).toBeInTheDocument();
      expect(screen.queryByRole("dialog", { name: PLAN_CHOICE_TITLE })).toBeNull();
    });
  });
});
