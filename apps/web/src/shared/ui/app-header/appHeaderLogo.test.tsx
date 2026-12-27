import { render, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { AppBackHeader } from "./AppBackHeader";
import { AppHeader } from "./AppHeader";

const HEADERS: [string, ReactElement][] = [
  ["AppHeader(마이페이지)", <AppHeader key="tabs" activeId="mypage" />],
  ["AppBackHeader(설정·결제)", <AppBackHeader key="back" back={{ to: "/settings", label: "설정" }} />],
];

describe("앱 헤더 로고", () => {
  it.each(HEADERS)("%s: 로고는 랜딩(/home.html?from=app)으로 가는 '수풀잉 홈' 링크다", (_name, header) => {
    render(<MemoryRouter>{header}</MemoryRouter>);

    const link = screen.getByRole("link", { name: "수풀잉 홈" });
    expect(link).toHaveAttribute("href", "/home.html?from=app");
    expect(within(link).getByRole("img", { name: "수풀잉 로고" })).toBeInTheDocument();
  });
});
