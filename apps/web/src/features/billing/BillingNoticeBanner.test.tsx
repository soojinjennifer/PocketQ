import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./useBillingStatus", () => ({ useBillingStatus: vi.fn() }));

const { useBillingStatus } = await import("./useBillingStatus");
const { BillingNoticeBanner } = await import("./BillingNoticeBanner");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("BillingNoticeBanner", () => {
  it("notice가 없으면 아무것도 그리지 않는다", () => {
    vi.mocked(useBillingStatus).mockReturnValue({ notice: null });
    const { container } = render(<BillingNoticeBanner />);
    expect(container).toBeEmptyDOMElement();
  });

  it.each([
    ["open_promo", "오픈 기념 무료 이용 중 · 12월 29일까지", "bg-fill-tint-brand"],
    ["trial", "무료 체험이 2일 남았어요", "bg-fill-tint-brand"],
    ["expired", "무료 체험이 종료되었어요. Basic으로 학습을 이어가세요.", "border-accent-orange"],
  ] as const)("%s → 서버 문구 그대로, 톤 %s", async (kind, message, toneClass) => {
    vi.mocked(useBillingStatus).mockReturnValue({ notice: { kind, message } });
    render(<BillingNoticeBanner />);
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(message));
    expect(screen.getByRole("status")).toHaveClass(toneClass);
  });
});
