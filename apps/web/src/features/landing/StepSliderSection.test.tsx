import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StepSliderSection } from "./StepSliderSection";
import { spyMediaPlayback, stubReducedMotion } from "./landingVideoTestUtils";

function stepVideo(): HTMLVideoElement {
  const video = screen.getByLabelText(/화면 설명:/);
  if (!(video instanceof HTMLVideoElement)) throw new Error("단계 화면 영상이 없다");
  return video;
}

describe("StepSliderSection", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("#how 섹션에 4단계 카드와 1단계 화면 설명 영상을 보여준다", () => {
    stubReducedMotion(false);
    spyMediaPlayback();
    render(<StepSliderSection />);

    const section = screen.getByRole("region", { name: /자기주도 수학 공부법/ });
    expect(section).toHaveAttribute("id", "how");
    // 4장 + 무한 넘김용 복제 1장(보조 기술에서는 숨김)
    expect(within(section).getAllByRole("listitem")).toHaveLength(4);
    const cards = within(section).getAllByRole("listitem", { hidden: true });
    expect(cards).toHaveLength(5);
    expect(cards[4]).toHaveAttribute("aria-hidden", "true");
    expect(cards[0]).toHaveAttribute("aria-current", "step");
    expect(screen.getByText("01 / 04")).toBeInTheDocument();
    expect(screen.getByText("STEP 1 · 사진 · 필기 문제 인식")).toBeInTheDocument();
    expect(stepVideo().getAttribute("src")).toMatch(/step-1.*\.mp4$/);
    expect(stepVideo().muted).toBe(true);
    expect(screen.getByText(/5초마다 다음 단계로 자동으로 넘어가요/)).toBeInTheDocument();
  });

  it("화면 설명 영상이 끝나면 다음 단계로 넘어가 그 단계 영상을 재생한다", () => {
    stubReducedMotion(false);
    const { play } = spyMediaPlayback();
    render(<StepSliderSection />);

    play.mockClear();
    fireEvent.ended(stepVideo());
    expect(screen.getByText("02 / 04")).toBeInTheDocument();
    expect(screen.getByText("STEP 2 · 풀이 과정 쓰기")).toBeInTheDocument();
    expect(stepVideo().getAttribute("src")).toMatch(/step-2.*\.mp4$/);
    expect(play).toHaveBeenCalled();
  });

  it("다음 버튼으로 4단계까지 가고, 처음에서 이전을 누르면 4단계로 간다", async () => {
    stubReducedMotion(false);
    spyMediaPlayback();
    render(<StepSliderSection />);

    fireEvent.click(screen.getByRole("button", { name: "다음 단계" }));
    expect(screen.getByText("02 / 04")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "이전 단계" }));
    expect(screen.getByText("01 / 04")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "이전 단계" }));
    await waitFor(() => expect(screen.getByText("04 / 04")).toBeInTheDocument());
    expect(screen.getByText("STEP 4 · 그래프·도형 단계별 설명")).toBeInTheDocument();
  });

  it("멈춤을 누르면 영상이 끝나도 넘어가지 않는다", () => {
    stubReducedMotion(false);
    const { pause } = spyMediaPlayback();
    render(<StepSliderSection />);

    fireEvent.click(screen.getByRole("button", { name: "단계 자동 넘김 멈춤" }));
    expect(pause).toHaveBeenCalled();
    fireEvent.ended(stepVideo());
    expect(screen.getByText("01 / 04")).toBeInTheDocument();
    expect(screen.getByText("STEP 1 화면 설명 멈춤")).toBeInTheDocument();
  });

  it("자동 재생이 거부되면(저전력 모드 등) 5초 뒤 다음 단계로 넘어간다", async () => {
    vi.useFakeTimers();
    stubReducedMotion(false);
    spyMediaPlayback("reject");
    render(<StepSliderSection />);

    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText("01 / 04")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByText("02 / 04")).toBeInTheDocument();
  });

  it("동작 줄이기 사용자에게는 재생·자동 넘김을 하지 않는다", () => {
    stubReducedMotion(true);
    const { play } = spyMediaPlayback();
    render(<StepSliderSection />);
    expect(play).not.toHaveBeenCalled();
    fireEvent.ended(stepVideo());
    expect(screen.getByText("01 / 04")).toBeInTheDocument();
  });
});
