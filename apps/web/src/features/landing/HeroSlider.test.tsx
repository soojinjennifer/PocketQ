import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HeroSlider } from "./HeroSlider";
import { spyMediaPlayback, stubReducedMotion } from "./landingVideoTestUtils";

function slideText(pattern: RegExp): HTMLElement {
  const node = screen.getByText(pattern).closest("p");
  if (!node) throw new Error("장면 문구가 없다");
  return node;
}

function videos(): HTMLVideoElement[] {
  return Array.from(document.querySelectorAll("video"));
}

describe("HeroSlider", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("페이지 H1(화면 밖)과 첫 장면(문제 인식)을 보여 주고, 배경 영상 두 개는 장식이다", () => {
    stubReducedMotion(false);
    spyMediaPlayback();
    render(<HeroSlider />);

    expect(screen.getByRole("heading", { level: 1, name: "수풀잉 · 수학 풀이 진단 튜터" })).toHaveClass("sr-only");
    expect(screen.getByRole("region", { name: "수풀잉 소개" })).toHaveAttribute("id", "top");
    expect(slideText(/답답했죠\?/)).not.toHaveAttribute("aria-hidden", "true");
    expect(slideText(/학생의 아이디어에서 출발했습니다/)).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText("01 / 02")).toBeInTheDocument();
    expect(screen.getByText("문제 인식 영상")).toBeInTheDocument();
    expect(videos()).toHaveLength(2);
    for (const video of videos()) {
      expect(video).toHaveAttribute("aria-hidden", "true");
      expect(video.muted).toBe(true);
    }
  });

  it("다음/이전 버튼으로 장면을 넘기고, 처음에서 이전을 누르면 마지막 장면으로 간다", () => {
    stubReducedMotion(false);
    spyMediaPlayback();
    render(<HeroSlider />);

    fireEvent.click(screen.getByRole("button", { name: "다음 장면" }));
    expect(screen.getByText("02 / 02")).toBeInTheDocument();
    expect(screen.getByText("해결 방법 영상")).toBeInTheDocument();
    expect(slideText(/학생의 아이디어에서 출발했습니다/)).not.toHaveAttribute("aria-hidden", "true");

    fireEvent.click(screen.getByRole("button", { name: "다음 장면" }));
    fireEvent.click(screen.getByRole("button", { name: "이전 장면" }));
    expect(screen.getByText("02 / 02")).toBeInTheDocument();
  });

  it("현재 장면 영상이 끝나면 다음 장면으로 넘어가고 그 영상을 재생한다", () => {
    stubReducedMotion(false);
    const { play } = spyMediaPlayback();
    render(<HeroSlider />);
    expect(play).toHaveBeenCalled();

    const [first] = videos();
    if (!first) throw new Error("영상이 없다");
    play.mockClear();
    fireEvent.ended(first);
    expect(screen.getByText("02 / 02")).toBeInTheDocument();
    expect(play).toHaveBeenCalled();
  });

  it("멈춤을 누르면 영상을 멈추고, 영상이 끝나도 넘어가지 않는다", () => {
    stubReducedMotion(false);
    const { pause } = spyMediaPlayback();
    render(<HeroSlider />);

    fireEvent.click(screen.getByRole("button", { name: "장면 자동 넘김 멈춤" }));
    expect(screen.getByRole("button", { name: "장면 자동 넘김 다시 시작" })).toBeInTheDocument();
    expect(pause).toHaveBeenCalled();
    const [first] = videos();
    if (!first) throw new Error("영상이 없다");
    fireEvent.ended(first);
    expect(screen.getByText("01 / 02")).toBeInTheDocument();
  });

  it("동작 줄이기 사용자에게는 재생하지 않는다(포스터)", () => {
    stubReducedMotion(true);
    const { play } = spyMediaPlayback();
    render(<HeroSlider />);
    expect(play).not.toHaveBeenCalled();
    for (const video of videos()) expect(video.getAttribute("poster")).toMatch(/hero-(problem|solution)-poster.*\.webp$/);
  });
});
