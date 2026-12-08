import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { MenuRow } from "./MenuRow";

function renderRow(node: React.ReactNode) {
  return render(<MemoryRouter>{node}</MemoryRouter>);
}

describe("MenuRow", () => {
  it("앱 안 링크는 쉐브론 자리를 그린다(장식)", () => {
    const { container } = renderRow(<MenuRow label="구독 신청" to="/billing/subscribe" />);
    expect(screen.getByRole("link", { name: "구독 신청" })).toHaveAttribute(
      "href",
      "/billing/subscribe",
    );
    expect(container.querySelector('[data-chevron="right"]')).toHaveAttribute(
      "aria-hidden",
      "true",
    );
  });

  it("외부 문서는 새 탭 + sr-only 안내", () => {
    renderRow(<MenuRow label="이용약관" href="/terms.html" />);
    const link = screen.getByRole("link", { name: "이용약관 (새 탭)" });
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("버튼 행(로그아웃)은 쉐브론 없이 onClick", () => {
    const onClick = vi.fn();
    const { container } = renderRow(<MenuRow label="로그아웃" onClick={onClick} />);
    fireEvent.click(screen.getByRole("button", { name: "로그아웃" }));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(container.querySelector("[data-chevron]")).toBeNull();
  });

  it("정적 행은 값을 함께 보여 주고 누를 수 없다", () => {
    renderRow(<MenuRow label="현재 플랜" value="무료 체험" />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("무료 체험")).toBeInTheDocument();
  });

  it("행 사이는 구분선, 카드의 마지막 행은 구분선 없음(BILL-10A~E)", () => {
    renderRow(
      <div>
        <MenuRow label="이용약관" href="/terms.html" />
        <MenuRow label="로그아웃" onClick={() => {}} />
      </div>,
    );
    const first = screen.getByRole("link", { name: "이용약관 (새 탭)" });
    const last = screen.getByRole("button", { name: "로그아웃" });
    for (const row of [first, last]) expect(row).toHaveClass("border-b", "border-separator", "last:border-b-0");
    // jsdom은 :last-child 변형을 계산하지 않는다 — 클래스가 걸린 행이 실제로 부모의 마지막 자식인지 확인한다.
    expect(last.parentElement?.lastElementChild).toBe(last);
    expect(first.parentElement?.lastElementChild).not.toBe(first);
  });
});
