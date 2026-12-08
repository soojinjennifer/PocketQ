import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PlanSummary } from "./PlanSummary";

describe("PlanSummary", () => {
  it("가운데 정렬 상자(radius 12, 위아래 12·좌우 8, 줄 간격 2)", () => {
    render(<PlanSummary plan="Basic" message="다음 결제일 2027년 1월 30일" tone="basic" />);
    const box = screen.getByText("Basic").parentElement;
    expect(box).toHaveClass("flex", "flex-col", "items-center", "text-center", "rounded-[12px]", "px-2", "py-3", "gap-0.5");
    expect(screen.getByText("다음 결제일 2027년 1월 30일")).toHaveClass("text-label-secondary");
  });

  it.each([
    ["basic", "bg-plan-summary-basic"],
    ["free", "bg-plan-summary-free"],
    ["ended", "bg-plan-summary-ended"],
  ] as const)("tone=%s는 토큰 배경 %s만 쓴다", (tone, expected) => {
    render(<PlanSummary plan="플랜" message={null} tone={tone} />);
    const box = screen.getByText("플랜").parentElement;
    expect(box).toHaveClass(expected);
    expect(box).toHaveAttribute("data-tone", tone);
    const backgrounds = (box?.className ?? "").split(" ").filter((name) => name.startsWith("bg-"));
    expect(backgrounds).toEqual([expected]);
  });

  it("안내 문구가 없으면 플랜 이름만", () => {
    render(<PlanSummary plan="이용 종료" message={null} tone="ended" />);
    expect(screen.getByText("이용 종료").parentElement?.children).toHaveLength(1);
  });
});
