import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PublicPageShell } from "./PublicPageShell";

describe("PublicPageShell", () => {
  it("align='top'이면 본문은 위쪽 정렬(6A)", () => {
    render(<PublicPageShell align="top">본문</PublicPageShell>);
    const main = screen.getByRole("main");
    expect(main).toHaveClass("flex-1", "items-center");
    expect(main).not.toHaveClass("justify-center");
  });

  it("align='center'면 로고 행 아래 남은 높이에서 세로 가운데(결과 카드), 틀은 dvh 최소 높이라 긴 본문은 스크롤", () => {
    const { container } = render(<PublicPageShell align="center">본문</PublicPageShell>);
    expect(screen.getByRole("main")).toHaveClass("flex-1", "justify-center");
    expect(container.firstElementChild).toHaveClass("min-h-dvh");
    for (const fixed of ["h-dvh", "h-screen", "min-h-screen", "overflow-hidden"])
      expect(container.firstElementChild).not.toHaveClass(fixed);
  });

  it("inert면 헤더·본문이 inert, overlay는 main 밖", () => {
    render(
      <PublicPageShell align="center" inert overlay={<div role="dialog" aria-label="확인" />}>
        본문
      </PublicPageShell>,
    );
    expect(screen.getByRole("main")).toHaveAttribute("inert");
    expect(screen.getByRole("banner")).toHaveAttribute("inert");
    expect(screen.getByRole("main").contains(screen.getByRole("dialog"))).toBe(false);
  });
});
