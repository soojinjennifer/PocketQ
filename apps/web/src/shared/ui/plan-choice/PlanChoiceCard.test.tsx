import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PlanChoiceCard, PlanChoiceGroup } from "./PlanChoiceCard";

function renderCard(align?: "start" | "center") {
  const onAction = vi.fn();
  render(
    <PlanChoiceGroup>
      <PlanChoiceCard
        name="크레딧 충전"
        price="10,000원부터"
        description="문제 1개 = 10크레딧(1,000원) · 결제일부터 1년 이용"
        actionLabel="충전하기"
        onAction={onAction}
        {...(align ? { align } : {})}
      />
    </PlanChoiceGroup>,
  );
  return onAction;
}

describe("PlanChoiceCard", () => {
  it("이름 h3로 이름 붙은 영역, 가격·설명·버튼 순서, 버튼은 onAction", () => {
    const onAction = renderCard();
    const region = screen.getByRole("region", { name: "크레딧 충전" });
    expect(screen.getByRole("heading", { level: 3, name: "크레딧 충전" })).toBeInTheDocument();
    expect(region).toHaveTextContent("크레딧 충전10,000원부터문제 1개 = 10크레딧(1,000원) · 결제일부터 1년 이용충전하기");
    fireEvent.click(screen.getByRole("button", { name: "충전하기" }));
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("기본(start): 왼쪽 정렬, 설명이 남은 높이를 채운다 / center: 가운데 정렬, 설명 flex-1 없음", () => {
    renderCard();
    const start = screen.getByRole("region", { name: "크레딧 충전" });
    expect(start.className).not.toContain("text-center");
    expect(screen.getByText(/결제일부터 1년 이용/).className).toContain("flex-1");
  });

  it("center: items-center text-center", () => {
    renderCard("center");
    const card = screen.getByRole("region", { name: "크레딧 충전" });
    expect(card.className).toContain("items-center");
    expect(card.className).toContain("text-center");
    expect(screen.getByText(/결제일부터 1년 이용/).className).not.toContain("flex-1");
  });

  it("묶음은 flex-wrap, 카드는 flex-1 basis-0(min-w-0 없음)", () => {
    renderCard();
    const card = screen.getByRole("region", { name: "크레딧 충전" });
    expect(card.parentElement?.className).toBe("flex flex-wrap gap-3");
    expect(card.className).toContain("flex-1 basis-0");
    expect(card.className).not.toContain("min-w-0");
  });
});
