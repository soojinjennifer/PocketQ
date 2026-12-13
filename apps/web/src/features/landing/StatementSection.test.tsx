import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { StatementSection } from "./StatementSection";

function stubReducedMotion(matches: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
}

describe("StatementSection", () => {
  let play: MockInstance<HTMLMediaElement["play"]>;
  let pause: MockInstance<HTMLMediaElement["pause"]>;

  beforeEach(() => {
    // jsdom은 미디어 재생을 구현하지 않는다.
    play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("큰 문구를 섹션 제목(H2)으로, 오너 원문을 본문으로 보여준다", () => {
    stubReducedMotion(false);
    render(<StatementSection />);

    expect(
      screen.getByRole("heading", { level: 2, name: "궁금한 개념과 풀이 과정을 내가 알 수 있을 때까지 끝까지! 언제든지!" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/그대로 외우고 있지는 않나요\?/)).toBeInTheDocument();
    expect(screen.getByText(/그럼 조금만 바뀐 문제도 풀기 어려워요/)).toBeInTheDocument();
    expect(screen.getByText("AI가 원리를 알려주고,")).toBeInTheDocument();
    expect(screen.getByText(/혹은 다른 방법으로 더 잘 풀 수 있게!/)).toBeInTheDocument();
  });

  it("IntersectionObserver가 없어도(jsdom) 내용이 숨겨진 채 남지 않는다", () => {
    stubReducedMotion(false);
    render(<StatementSection />);

    expect(screen.getByText(/그대로 외우고 있지는 않나요\?/).className).toContain("opacity-100");
  });

  it("데모 영상은 포스터가 있는 음소거·반복·인라인 영상이고, 화면에 있으면 자동 재생한다", () => {
    stubReducedMotion(false);
    render(<StatementSection />);

    const video = screen.getByLabelText(/수풀잉 실제 사용 화면/);
    if (!(video instanceof HTMLVideoElement)) {
      throw new Error("데모 영상이 <video>가 아니다");
    }
    expect(video.getAttribute("src")).toMatch(/demo-loop-720.*\.mp4$/);
    expect(video.getAttribute("poster")).toMatch(/demo-loop-poster.*\.webp$/);
    expect(video.muted).toBe(true);
    expect(video.loop).toBe(true);
    expect(video.controls).toBe(true);
    expect(video.hasAttribute("playsinline")).toBe(true);
    expect(play).toHaveBeenCalled();
  });

  it("동작 줄이기 사용자에게는 데모 영상을 자동 재생하지 않는다", () => {
    stubReducedMotion(true);
    render(<StatementSection />);

    expect(play).not.toHaveBeenCalled();
    expect(pause).toHaveBeenCalled();
  });
});
