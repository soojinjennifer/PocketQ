import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ScreenTitle } from "./ScreenTitle";

describe("ScreenTitle", () => {
  it("기본 size는 Title 2(22/28 Bold) — 기존 DOM 그대로", () => {
    render(<ScreenTitle title="설정" />);
    const heading = screen.getByRole("heading", { level: 1, name: "설정" });
    expect(heading).toHaveClass("text-label-primary", "text-[22px]", "leading-[28px]", "font-bold");
    expect(heading).not.toHaveClass("text-[28px]");
  });

  it("size='title1'은 28/34 Bold, align='center'면 가운데 정렬", () => {
    render(<ScreenTitle title="구독 결제" size="title1" align="center" />);
    const heading = screen.getByRole("heading", { level: 1, name: "구독 결제" });
    expect(heading).toHaveClass("text-[28px]", "leading-[34px]", "font-bold");
    expect(heading).not.toHaveClass("text-[22px]");
    expect(heading.parentElement).toHaveClass("text-center");
  });

  it("기본 태그는 h1, as='h2'면 같은 스타일의 h2(한 화면에 h1 하나)", () => {
    render(
      <>
        <ScreenTitle title="구독 결제" size="title1" align="center" />
        <ScreenTitle title="Basic 구독 신청" as="h2" id="checkout-title" />
      </>,
    );
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    const card = screen.getByRole("heading", { level: 2, name: "Basic 구독 신청" });
    expect(card.tagName).toBe("H2");
    expect(card).toHaveAttribute("id", "checkout-title");
    expect(card).toHaveClass("text-label-primary", "text-[22px]", "leading-[28px]", "font-bold");
  });

  it("as='h3'면 같은 Title 2 스타일의 h3(섹션 제목 아래 카드 제목)", () => {
    render(<ScreenTitle title="Basic 구독 신청" as="h3" />);
    const card = screen.getByRole("heading", { level: 3, name: "Basic 구독 신청" });
    expect(card.tagName).toBe("H3");
    expect(card).toHaveClass("text-[22px]", "leading-[28px]", "font-bold");
  });
});
