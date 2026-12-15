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
    expect(slideText(/학생의 아이디어로 시작되었습니다/)).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText("01 / 02")).toBeInTheDocument();
    expect(screen.getByText("이런 고민 있지 않나요?")).toBeInTheDocument();
    expect(videos()).toHaveLength(2);
    for (const video of videos()) {
      expect(video).toHaveAttribute("aria-hidden", "true");
      expect(video.muted).toBe(true);
    }
  });

  it("장면 문구는 Figma 문구·줄바꿈(1024 이상)이고 Bold 31px다", () => {
    stubReducedMotion(false);
    spyMediaPlayback();
    render(<HeroSlider />);

    const first = slideText(/답답했죠\?/);
    expect(first.textContent).toBe(
      "학원에서 이유도 모르고 그냥 외우기만 했던 수학, 답답했죠? 혼자 천천히 생각하면서 내가 스스로 풀고, 내가 푸는 방법이 맞았는지 딱 맞춰서 알려주는 선생님이 있으면 얼마나 좋을까?",
    );
    expect(first.querySelectorAll("br")).toHaveLength(3);
    expect(first).toHaveClass("font-bold", "lg:text-[31px]");
    const second = slideText(/학생의 아이디어로 시작되었습니다/);
    expect(second.textContent).toBe(
      "수풀잉은 여러분과 같은 학생의 아이디어로 시작되었습니다 인공지능을 이용해서 내 풀이 방법을 검토해 주고, 궁금증이 풀릴 때까지 질문하면서 답을 끝까지 알려줬으면 좋겠다는 생각, 바로 여기에서부터 출발했습니다.",
    );
    expect(second.querySelectorAll("br")).toHaveLength(3);
  });

  it("다음/이전 버튼으로 장면을 넘기고, 처음에서 이전을 누르면 마지막 장면으로 간다", () => {
    stubReducedMotion(false);
    spyMediaPlayback();
    render(<HeroSlider />);

    fireEvent.click(screen.getByRole("button", { name: "다음 장면" }));
    expect(screen.getByText("02 / 02")).toBeInTheDocument();
    expect(screen.getByText("어떻게 해결할 수 있을까요?")).toBeInTheDocument();
    expect(slideText(/학생의 아이디어로 시작되었습니다/)).not.toHaveAttribute("aria-hidden", "true");

    fireEvent.click(screen.getByRole("button", { name: "다음 장면" }));
    fireEvent.click(screen.getByRole("button", { name: "이전 장면" }));
    expect(screen.getByText("02 / 02")).toBeInTheDocument();
  });

  it("←/멈춤/→는 Figma 알약(높이 22)이고, 터치 영역은 44×44 히트 영역으로 넓힌다", () => {
    stubReducedMotion(false);
    spyMediaPlayback();
    render(<HeroSlider />);

    for (const name of ["이전 장면", "장면 자동 넘김 멈춤", "다음 장면"]) {
      const button = screen.getByRole("button", { name });
      expect(button).toHaveClass("h-[22px]", "w-8", "md:w-12", "rounded-full", "after:min-h-11", "after:min-w-11");
    }
    expect(screen.getByRole("button", { name: "다음 장면" })).toHaveClass("bg-landing-label-on-deep/95");
    expect(screen.getByRole("button", { name: "다음 장면" })).not.toHaveClass("shadow-landing-button-soft");
    expect(screen.getByRole("button", { name: "이전 장면" })).toHaveClass("bg-landing-label-on-deep/14");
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
