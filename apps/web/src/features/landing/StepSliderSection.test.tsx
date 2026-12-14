import { act, fireEvent, render, screen, within } from "@testing-library/react";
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
    // 카드는 4장뿐이다(4번 뒤에 1번을 복제해 이어 붙이지 않는다).
    const cards = within(section).getAllByRole("listitem", { hidden: true });
    expect(cards).toHaveLength(4);
    expect(cards[0]).toHaveAttribute("aria-current", "step");
    expect(screen.getByText("01 / 04")).toBeInTheDocument();
    expect(screen.getByText("STEP 1 · 사진 · 필기 문제 인식")).toBeInTheDocument();
    expect(stepVideo().getAttribute("src")).toMatch(/step-1.*\.mp4$/);
    expect(stepVideo().muted).toBe(true);
    expect(screen.getByText("자동 재생 중")).toBeInTheDocument();
    // 플레이어 제목(Figma `Step Title`)만 보이고 설명 문단은 보이지 않는다(영상의 aria-label로만 남는다).
    expect(screen.getByText("손글씨로 쓰면,", { selector: "span" })).toBeInTheDocument();
    expect(screen.queryByText(/모습을 화면 설명 영상으로 보여줘요/)).toBeNull();
  });

  it("카드 문구는 Figma(2026-12-14 오너 수정)와 같다", () => {
    stubReducedMotion(false);
    spyMediaPlayback();
    render(<StepSliderSection />);
    const cards = within(screen.getByRole("region", { name: /자기주도 수학 공부법/ })).getAllByRole("listitem");
    expect(cards[0]).toHaveTextContent("시험지나, 문제집을 찍거나, 사진보관함에서 고르거나, 혹은 Tablet Pencil로 직접 써서 문제를 인식 시킬 수 있어요");
    expect(cards[1]).toHaveTextContent("“아직 못 풀겠어요”를 선택하면 바로 풀이를 알려줘요.");
    expect(cards[1]).toHaveTextContent("내 풀이 과정이 맞았는지 알려줄 수도 있죠!");
    expect(cards[2]).toHaveTextContent("원리를 끝까지 질문하여,");
  });

  it("화면 설명 영상이 끝나면 다음 단계로 넘어가 그 단계 영상을 재생한다", () => {
    stubReducedMotion(false);
    const { play } = spyMediaPlayback();
    render(<StepSliderSection />);

    play.mockClear();
    fireEvent.ended(stepVideo());
    expect(screen.getByText("02 / 04")).toBeInTheDocument();
    expect(screen.getByText("STEP 2 · 풀이 과정 쓰기")).toBeInTheDocument();
    expect(screen.getByText("AI가 바로 체크해줘요")).toBeInTheDocument();
    expect(stepVideo().getAttribute("src")).toMatch(/step-2.*\.mp4$/);
    expect(play).toHaveBeenCalled();
  });

  it("4단계 다음에는 1단계로 돌아가고, 처음에서 이전을 누르면 4단계로 간다", () => {
    stubReducedMotion(false);
    spyMediaPlayback();
    render(<StepSliderSection />);

    fireEvent.click(screen.getByRole("button", { name: "다음 단계" }));
    expect(screen.getByText("02 / 04")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "이전 단계" }));
    expect(screen.getByText("01 / 04")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "이전 단계" }));
    expect(screen.getByText("04 / 04")).toBeInTheDocument();
    expect(screen.getByText("STEP 4 · 그래프·도형 단계별 설명")).toBeInTheDocument();
    expect(screen.getByText("과정 이해가 쏙쏙!")).toBeInTheDocument();
    const cards = screen.getAllByRole("listitem");
    expect(cards[3]).toHaveAttribute("aria-current", "step");

    fireEvent.click(screen.getByRole("button", { name: "다음 단계" }));
    expect(screen.getByText("01 / 04")).toBeInTheDocument();
    expect(cards[0]).toHaveAttribute("aria-current", "step");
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
    expect(screen.getByText("멈춤")).toBeInTheDocument();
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
