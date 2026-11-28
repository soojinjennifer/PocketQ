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
});
