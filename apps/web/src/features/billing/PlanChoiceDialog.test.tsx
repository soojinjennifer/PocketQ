import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PlanChoiceDialog } from "./PlanChoiceDialog";

const PLAN = { id: "basic_monthly", name: "Basic", amount: 27000, interval: "month" } as const;
const CREDIT = { minPackAmount: 10000, creditsPerProblem: 10, wonPerCredit: 100 };

function renderDialog(withBasic: boolean) {
  const handlers = { onStartBasic: vi.fn(), onCharge: vi.fn(), onDismiss: vi.fn() };
  render(<PlanChoiceDialog basic={withBasic ? { plan: PLAN, needsAge: false } : null} credit={CREDIT} {...handlers} />);
  return handlers;
}

describe("PlanChoiceDialog (BILL-12A)", () => {
  it("두 카드(Basic → 크레딧 순서), Figma 문구 + 서버 숫자, 처음 포커스 X", () => {
    const handlers = renderDialog(true);
    const dialog = screen.getByRole("dialog", { name: "계속 풀려면 이용 방법을 골라 주세요" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(screen.getByRole("button", { name: "닫기" })).toHaveFocus();

    const regions = within(dialog).getAllByRole("region");
    expect(regions.map((r) => within(r).getByRole("heading", { level: 3 }).textContent)).toEqual([
      "Basic 월정액",
      "크레딧 충전",
    ]);
    const basic = screen.getByRole("region", { name: "Basic 월정액" });
    expect(within(basic).getByText("월 27,000원")).toBeInTheDocument();
    expect(within(basic).getByText("문제 무제한 · 자동결제, 언제든 해지")).toBeInTheDocument();
    const credit = screen.getByRole("region", { name: "크레딧 충전" });
    expect(within(credit).getByText("10,000원부터")).toBeInTheDocument();
    expect(within(credit).getByText("문제 1개 = 10크레딧(1,000원) · 결제일부터 1년 이용")).toBeInTheDocument();
    expect(credit.className).not.toContain("text-center");

    fireEvent.click(within(basic).getByRole("button", { name: "Basic으로 시작하기" }));
    fireEvent.click(within(credit).getByRole("button", { name: "충전하기" }));
    expect(handlers.onStartBasic).toHaveBeenCalledTimes(1);
    expect(handlers.onCharge).toHaveBeenCalledTimes(1);
  });

  it("Basic 닫힘(12A-b): 크레딧 카드 한 장, 가운데 정렬", () => {
    renderDialog(false);
    expect(screen.queryByRole("region", { name: "Basic 월정액" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Basic으로 시작하기" })).not.toBeInTheDocument();
    const credit = screen.getByRole("region", { name: "크레딧 충전" });
    expect(credit.className).toContain("text-center");
  });

  it("X·Escape → onDismiss", () => {
    const handlers = renderDialog(true);
    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(handlers.onDismiss).toHaveBeenCalledTimes(2);
  });
});
