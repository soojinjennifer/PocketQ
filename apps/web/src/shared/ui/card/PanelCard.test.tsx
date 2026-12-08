import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PanelCard } from "./PanelCard";

describe("PanelCard", () => {
  it("form·list 표면은 기존 값 그대로", () => {
    render(
      <>
        <PanelCard variant="form">폼</PanelCard>
        <PanelCard variant="list">목록</PanelCard>
      </>,
    );
    expect(screen.getByText("폼")).toHaveClass("gap-4", "rounded-[16px]", "bg-bg-elevated", "p-6");
    expect(screen.getByText("목록")).toHaveClass("rounded-[16px]", "bg-bg-elevated", "px-6", "py-2");
  });

  it("table은 좌우 24px·위아래 16px(BILL-11), 그림자 없음", () => {
    render(
      <PanelCard variant="table" as="section" aria-label="결제 내역">
        표
      </PanelCard>,
    );
    const card = screen.getByRole("region", { name: "결제 내역" });
    expect(card).toHaveClass("flex", "w-full", "flex-col", "rounded-[16px]", "bg-bg-elevated", "px-6", "py-4");
    expect(card).not.toHaveClass("p-6", "py-2");
    expect(card.className).not.toMatch(/shadow/);
  });

  it("tone 기본값은 흰 표면, light-green은 토큰 클래스 bg-fill-light-green만(BILL-5A)", () => {
    render(
      <>
        <PanelCard variant="form" tone="default">기본</PanelCard>
        <PanelCard variant="form" tone="light-green">연녹</PanelCard>
      </>,
    );
    expect(screen.getByText("기본").className).toBe("flex w-full flex-col gap-4 rounded-[16px] bg-bg-elevated p-6");
    const tinted = screen.getByText("연녹");
    expect(tinted).toHaveClass("gap-4", "rounded-[16px]", "p-6", "bg-fill-light-green");
    expect(tinted).not.toHaveClass("bg-bg-elevated");
  });
});
