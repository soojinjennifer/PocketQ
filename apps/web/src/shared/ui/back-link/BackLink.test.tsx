import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { BackLink } from "./BackLink";

describe("BackLink", () => {
  it("터치 높이 44px(20px 글줄 + 위아래 10px) — jsdom은 레이아웃이 없어 클래스로 단언, 쉐브론은 왼쪽 방향 24px", () => {
    const { container } = render(
      <MemoryRouter>
        <BackLink to="/mypage" label="마이페이지" />
      </MemoryRouter>,
    );
    const link = screen.getByRole("link", { name: "마이페이지" });
    expect(link).toHaveAttribute("href", "/mypage");
    expect(link).toHaveClass("inline-flex", "items-center", "py-2.5", "leading-[20px]");
    const chevron = container.querySelector('[data-chevron="left"]');
    expect(chevron).toHaveClass("w-6", "-scale-x-100");
    expect(chevron?.querySelector("img")).toHaveClass("size-6", "max-w-none");
    expect(chevron?.querySelector("img")).toHaveAttribute("alt", "");
  });
});
