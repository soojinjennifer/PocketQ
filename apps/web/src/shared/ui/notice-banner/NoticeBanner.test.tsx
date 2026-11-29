import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { NoticeBanner } from "./NoticeBanner";

describe("NoticeBanner", () => {
  it("role=status로 문구를 알린다", () => {
    render(<NoticeBanner tone="info">오픈 기념 무료 이용 중 · 12월 29일까지</NoticeBanner>);
    expect(screen.getByRole("status")).toHaveTextContent("오픈 기념 무료 이용 중 · 12월 29일까지");
    expect(screen.getByText("오픈 기념 무료 이용 중 · 12월 29일까지")).toBeInTheDocument();
  });

  it("tone별 토큰 스타일(info=fill-tint-brand, warning=bg-elevated + accent-orange 테두리)", () => {
    const { rerender } = render(<NoticeBanner tone="info">a</NoticeBanner>);
    expect(screen.getByRole("status")).toHaveClass("bg-fill-tint-brand");
    rerender(<NoticeBanner tone="warning">a</NoticeBanner>);
    expect(screen.getByRole("status")).toHaveClass("bg-bg-elevated", "border", "border-accent-orange");
  });

  it("아이콘은 장식(aria-hidden)이고 tone별 글자가 다르다", () => {
    const { container, rerender } = render(<NoticeBanner tone="info">안내</NoticeBanner>);
    const icon = () => container.querySelector('[aria-hidden="true"]');
    expect(icon()).toHaveTextContent("i");
    expect(icon()).toHaveClass("bg-brand");
    rerender(<NoticeBanner tone="warning">종료</NoticeBanner>);
    expect(icon()).toHaveTextContent("!");
    expect(icon()).toHaveClass("bg-accent-orange");
  });

  it("한국어 단어 단위 줄바꿈", () => {
    render(<NoticeBanner tone="info">문구</NoticeBanner>);
    expect(screen.getByText("문구")).toHaveClass("break-keep");
  });

  it("action 슬롯은 있을 때만 그린다", () => {
    const { rerender } = render(<NoticeBanner tone="warning">종료</NoticeBanner>);
    expect(screen.queryByRole("button")).toBeNull();
    rerender(
      <NoticeBanner tone="warning" action={<button type="button">시작하기</button>}>
        종료
      </NoticeBanner>,
    );
    expect(screen.getByRole("button", { name: "시작하기" })).toBeInTheDocument();
  });

  it("좁은 폭에서는 action이 본문 아래 줄로 내려가고(basis-full·오른쪽 정렬), sm 이상에서는 한 줄(sm:basis-auto)", () => {
    render(
      <NoticeBanner tone="warning" action={<button type="button">시작하기</button>}>
        무료 이용이 끝났어요
      </NoticeBanner>,
    );
    const banner = screen.getByRole("status");
    expect(banner).toHaveClass("flex", "flex-wrap");
    const body = screen.getByText("무료 이용이 끝났어요");
    expect(body).toHaveClass("min-w-0", "flex-1");
    const actionWrapper = screen.getByRole("button", { name: "시작하기" }).parentElement;
    expect(actionWrapper?.parentElement).toBe(banner);
    expect(actionWrapper).toHaveClass("flex", "shrink-0", "basis-full", "justify-end", "sm:basis-auto");
    // 본문 다음 형제가 action 래퍼(줄바꿈 시 본문 아래).
    expect(body.nextElementSibling).toBe(actionWrapper);
  });
});
