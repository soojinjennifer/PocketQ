import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { AppPageShell } from "./AppPageShell";

describe("AppPageShell", () => {
  it("기본 헤더는 문제풀기/마이페이지 탭(기존 그대로), 뒤로 가기 링크 없음", () => {
    render(
      <MemoryRouter>
        <AppPageShell align="top">본문</AppPageShell>
      </MemoryRouter>,
    );
    expect(screen.getByRole("button", { name: "마이페이지" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "설정" })).not.toBeInTheDocument();
  });

  it("header='back'이면 로고 + 뒤로 가기 링크 한 행이고 탭은 없다", () => {
    render(
      <MemoryRouter>
        <AppPageShell align="top" header="back" back={{ to: "/settings", label: "설정" }}>
          본문
        </AppPageShell>
      </MemoryRouter>,
    );
    const banner = screen.getByRole("banner");
    expect(banner).toHaveClass("flex", "items-center", "gap-2.5", "px-5");
    expect(screen.getByRole("link", { name: "설정" })).toHaveAttribute("href", "/settings");
    expect(screen.getByRole("img", { name: "수풀잉 로고" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "마이페이지" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "문제풀기" })).not.toBeInTheDocument();
  });

  it("inert면 header='back'의 헤더와 본문이 모두 inert, overlay는 main 밖", () => {
    render(
      <MemoryRouter>
        <AppPageShell
          align="top"
          header="back"
          back={{ to: "/settings", label: "설정" }}
          inert
          overlay={<div data-testid="overlay">모달</div>}
        >
          본문
        </AppPageShell>
      </MemoryRouter>,
    );
    const banner = document.querySelector("header");
    const main = document.querySelector("main");
    expect(banner).toHaveAttribute("inert");
    expect(main).toHaveAttribute("inert");
    expect(main).not.toContainElement(screen.getByTestId("overlay"));
  });
});
