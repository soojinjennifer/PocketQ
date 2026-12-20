import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import type { CheckoutPreviewOpen } from "shared-types";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../shared/api/billingCheckout", () => ({ fetchCheckoutPreview: vi.fn(), postAgeDeclaration: vi.fn() }));
vi.mock("../../../shared/api/billingCredits", () => ({ fetchCreditCheckoutPreview: vi.fn() }));

const { fetchCheckoutPreview } = await import("../../../shared/api/billingCheckout");
const { fetchCreditCheckoutPreview } = await import("../../../shared/api/billingCredits");
const { SubscriptionRequiredModal } = await import("../SubscriptionRequiredModal");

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

/** C4 범위 밖 진입점(12A·12D Figma 대기): 402 결제 유도 팝업은 크레딧을 조회하지도 보여 주지도 않는다. */
describe("402 결제 유도 팝업 — 크레딧 진입점 없음", () => {
  it("크레딧 미리보기를 부르지 않고, 크레딧 문구·충전 링크가 없다", async () => {
    vi.mocked(fetchCheckoutPreview).mockResolvedValue(OPEN_PREVIEW);
    vi.mocked(fetchCreditCheckoutPreview).mockResolvedValue({ available: false });
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <SubscriptionRequiredModal onDismiss={() => {}} />
      </MemoryRouter>,
    );
    expect(await screen.findByRole("button", { name: "월 27,000원으로 시작하기" })).toBeInTheDocument();
    expect(screen.queryByText(/크레딧/)).not.toBeInTheDocument();
    expect(document.querySelector('a[href^="/billing/credits"]')).toBeNull();
    expect(fetchCreditCheckoutPreview).not.toHaveBeenCalled();
  });
});
