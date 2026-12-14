import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ComicBanner } from "./ComicBanner";
import { stubReducedMotion } from "./landingVideoTestUtils";

function openComic() {
  fireEvent.click(screen.getByRole("button", { name: /1화 보기/ }));
}

describe("ComicBanner", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.documentElement.style.overflow = "";
  });

  it("띠 배너에 만화 제목과 `1화 보기` 버튼을 보여준다", () => {
    stubReducedMotion(false);
    render(<ComicBanner />);

    const banner = screen.getByRole("complementary", { name: "수학만화 1화" });
    expect(banner).toHaveTextContent("정답 대신 ‘왜?’를 알려주는 수학만화");
    expect(screen.getByRole("button", { name: /1화 보기/ })).toHaveAttribute("aria-haspopup", "dialog");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("`1화 보기`를 누르면 팝업이 뜨고, 잠시 뒤 표지가 열려 1쪽을 보여준다", () => {
    vi.useFakeTimers();
    stubReducedMotion(false);
    render(<ComicBanner />);
    openComic();

    const dialog = screen.getByRole("dialog", { name: /수학만화/ });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(screen.getByRole("button", { name: "만화 닫기" })).toHaveFocus();
    expect(document.documentElement.style.overflow).toBe("hidden");
    expect(screen.getByText("표지")).toBeInTheDocument();
    // 표지 + 1~5쪽(쪽마다 왼·오른) + 뒤표지 = 책장 6장.
    expect(screen.getAllByTestId("comic-leaf")).toHaveLength(6);

    act(() => {
      vi.advanceTimersByTime(650);
    });
    expect(screen.getByText("1 / 5쪽")).toBeInTheDocument();
  });

  it("다음·이전 버튼과 ←/→ 키로 한 쪽씩 넘기고, 넘기는 동안에는 다시 넘기지 않는다", () => {
    vi.useFakeTimers();
    stubReducedMotion(false);
    render(<ComicBanner />);
    openComic();
    act(() => {
      vi.advanceTimersByTime(650 + 1150);
    });

    fireEvent.click(screen.getByRole("button", { name: "다음 쪽" }));
    expect(screen.getByText("2 / 5쪽")).toBeInTheDocument();
    // 넘기는 중(1.15초)에는 무시한다.
    fireEvent.click(screen.getByRole("button", { name: "다음 쪽" }));
    expect(screen.getByText("2 / 5쪽")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1150);
    });

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "ArrowRight" });
    expect(screen.getByText("3 / 5쪽")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1150);
    });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "ArrowLeft" });
    expect(screen.getByText("2 / 5쪽")).toBeInTheDocument();
  });

  it("마지막 쪽 뒤 뒤표지에서 끝나고, `처음부터 다시 보기`로 표지로 돌아간다", () => {
    vi.useFakeTimers();
    stubReducedMotion(false);
    render(<ComicBanner />);
    openComic();
    act(() => {
      vi.advanceTimersByTime(650 + 1150);
    });
    for (let i = 0; i < 5; i += 1) {
      fireEvent.click(screen.getByRole("button", { name: "다음 쪽" }));
      act(() => {
        vi.advanceTimersByTime(1150);
      });
    }
    expect(screen.getByText("끝")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "다음 쪽" })).toBeDisabled();
    expect(screen.getByRole("link", { name: "무료 체험 시작하기" })).toHaveAttribute("href", "#start");

    fireEvent.click(screen.getByRole("button", { name: "처음부터 다시 보기" }));
    expect(screen.getByText("표지")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "이전 쪽" })).toBeDisabled();
  });

  it("Esc로 닫으면 배경 스크롤 잠금을 풀고 `1화 보기`로 포커스를 돌려준다", () => {
    stubReducedMotion(true);
    render(<ComicBanner />);
    const trigger = screen.getByRole("button", { name: /1화 보기/ });
    trigger.focus();
    openComic();

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.documentElement.style.overflow).toBe("");
    expect(trigger).toHaveFocus();
  });
});
