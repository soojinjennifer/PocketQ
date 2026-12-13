import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExplainVideoSection } from "./ExplainVideoSection";
import { spyMediaPlayback, stubReducedMotion } from "./landingVideoTestUtils";

function explainVideo(): HTMLVideoElement {
  const video = screen.getByLabelText(/^수풀잉 설명 영상:/);
  if (!(video instanceof HTMLVideoElement)) throw new Error("설명 영상이 없다");
  return video;
}

describe("ExplainVideoSection", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("음소거·반복·인라인 영상과 정지용 컨트롤을 두고, 화면 안에서 자동 재생한다", () => {
    stubReducedMotion(false);
    const { play } = spyMediaPlayback();
    render(<ExplainVideoSection />);

    const video = explainVideo();
    expect(video.getAttribute("src")).toMatch(/explain-720.*\.mp4$/);
    expect(video.getAttribute("poster")).toMatch(/explain-poster.*\.webp$/);
    expect(video.muted).toBe(true);
    expect(video.loop).toBe(true);
    expect(video.controls).toBe(true);
    expect(video.hasAttribute("playsinline")).toBe(true);
    expect(play).toHaveBeenCalled();
  });

  it("동작 줄이기 사용자에게는 자동 재생하지 않는다", () => {
    stubReducedMotion(true);
    const { play, pause } = spyMediaPlayback();
    render(<ExplainVideoSection />);
    expect(play).not.toHaveBeenCalled();
    expect(pause).toHaveBeenCalled();
  });
});
