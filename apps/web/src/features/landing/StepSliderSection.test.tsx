import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StepSliderSection } from "./StepSliderSection";
import { spyMediaPlayback, stubReducedMotion } from "./landingVideoTestUtils";

function stepVideo(): HTMLVideoElement {
  const video = screen.getByLabelText(/화면 설명:/);
  if (!(video instanceof HTMLVideoElement)) throw new Error("단계 화면 영상이 없다");
  return video;
}

function stepButtons(): HTMLElement[] {
  return within(screen.getByRole("group", { name: "단계 선택" })).getAllByRole("button");
}

function activeStepNumber(): number {
  return stepButtons().findIndex((button) => button.getAttribute("aria-current") === "step") + 1;
}

/** 플레이어(설명 + 영상)를 가로로 민다. 영상에서 시작해 부모의 포인터 처리기로 올라간다. */
function swipe(dx: number, dy = 0) {
  const target = stepVideo();
  fireEvent.pointerDown(target, { pointerId: 1, pointerType: "touch", button: 0, clientX: 200, clientY: 200 });
  fireEvent.pointerUp(target, { pointerId: 1, pointerType: "touch", button: 0, clientX: 200 + dx, clientY: 200 + dy });
}

function playbackBar(): HTMLElement {
  const bar = document.querySelector<HTMLElement>("[style*='width']");
  if (!bar) throw new Error("재생 막대가 없다");
  return bar;
}

const STEP_COPY = [
  {
    badge: "STEP 1 · 사진 · 필기 문제 인식",
    title: ["문제를 사진으로 찍거나", "손글씨로 쓰면,"],
    description: "시험지나 문제집을 찍거나,\n사진 보관함에서 고르거나,\n태블릿 펜슬로 문제를 쓸 수 있어요.",
  },
  {
    badge: "STEP 2 · 풀이 과정 쓰기",
    title: ["풀 수 있는 데까지", "혼자서 한번 풀어 보고,", "봐주세요를 선택하면,", "AI가 바로 체크해줘요"],
    description:
      "처음부터 하나도 모르겠으면 “아직 못 풀겠어요”. 틀려도 괜찮으니 한번 풀어 보고 “봐 주세요”를 누르면, 내 풀이 과정이 맞았는지 알려줘요.",
  },
  {
    badge: "STEP 3 · 정답과 함께 원리를 끝까지 질문",
    title: ["정답만이 아닌 과정과", "원리를 끝까지 질문하여,", "문제에 숨어있는", "원리를 이해하고", "응용력을 키울 수 있어요"],
    description:
      "“다른 방법으로”를 고르면 내가 푼 방법과 다른 방법으로도 풀고, 과정과 원리를 설명해요. 관련 질문을 이어서 고르며 끝까지 원리를 깨닫다 보면 응용력이 꾹꾹 채워져요!",
  },
  {
    badge: "STEP 4 · 그래프·도형 단계별 설명",
    title: ["그래프를 그리는 과정까지", "단계별로 알려줘서", "과정 이해가 쏙쏙!"],
    description:
      "종이 문제집은 최종 정답 그래프만 보이죠? 수풀잉과 함께라면 풀이 과정을 단계별 그래프로 확인하며 논리적인 사고를 길러요.",
  },
] as const;

describe("StepSliderSection", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("#how 섹션에 진행 바 4칸과 1단계 설명·화면 설명 영상을 보여준다(카드 목록은 없다)", () => {
    stubReducedMotion(false);
    spyMediaPlayback();
    render(<StepSliderSection />);

    const section = screen.getByRole("region", { name: /자기주도 수학 공부법/ });
    expect(section).toHaveAttribute("id", "how");
    expect(stepButtons().map((button) => button.getAttribute("aria-label"))).toEqual([
      "STEP 1: 사진 · 필기 문제 인식",
      "STEP 2: 풀이 과정 쓰기",
      "STEP 3: 정답과 함께 원리를 끝까지 질문",
      "STEP 4: 그래프·도형 단계별 설명",
    ]);
    expect(activeStepNumber()).toBe(1);
    expect(screen.getByText("STEP 1 · 사진 · 필기 문제 인식")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3 })).toHaveTextContent("문제를 사진으로 찍거나손글씨로 쓰면,");
    expect(screen.getByText(/태블릿 펜슬로 문제를 쓸 수 있어요/)).toHaveClass("whitespace-pre-line");
    expect(stepVideo().getAttribute("src")).toMatch(/step-1.*\.mp4$/);
    expect(stepVideo().muted).toBe(true);
    expect(within(section).queryAllByRole("listitem", { hidden: true })).toHaveLength(0);
    expect(screen.queryByText(/\d\d \/ 04/)).toBeNull();
    expect(screen.queryByRole("button", { name: /다음 단계|이전 단계/ })).toBeNull();
  });

  it("단계별 배지·제목·설명은 Figma 데스크톱 변형(2026-12-15 오너 문구)과 같다", () => {
    stubReducedMotion(false);
    spyMediaPlayback();
    render(<StepSliderSection />);

    STEP_COPY.forEach((copy, i) => {
      fireEvent.click(stepButtons()[i] as HTMLElement);
      expect(screen.getByText(copy.badge)).toBeInTheDocument();
      const heading = screen.getByRole("heading", { level: 3 });
      expect(heading.textContent).toBe(copy.title.join(""));
      expect(heading.querySelectorAll("br")).toHaveLength(copy.title.length - 1);
      const description = heading.nextElementSibling;
      expect(description?.textContent).toBe(copy.description);
    });
  });

  it("진행 바 칸을 누르면 그 단계와 영상으로 바뀐다", () => {
    stubReducedMotion(false);
    spyMediaPlayback();
    render(<StepSliderSection />);

    fireEvent.click(screen.getByRole("button", { name: "STEP 3: 정답과 함께 원리를 끝까지 질문" }));
    expect(activeStepNumber()).toBe(3);
    expect(screen.getByText("STEP 3 · 정답과 함께 원리를 끝까지 질문")).toBeInTheDocument();
    expect(stepVideo().getAttribute("src")).toMatch(/step-3.*\.mp4$/);
    expect(stepVideo()).toHaveAccessibleName(/^STEP 3 화면 설명:/);
  });

  it("플레이어를 왼쪽으로 밀면 다음, 오른쪽으로 밀면 이전 단계로 가고 처음↔끝을 순환한다", () => {
    stubReducedMotion(false);
    spyMediaPlayback();
    render(<StepSliderSection />);

    swipe(-80);
    expect(activeStepNumber()).toBe(2);
    swipe(80);
    expect(activeStepNumber()).toBe(1);
    swipe(80);
    expect(activeStepNumber()).toBe(4);
    swipe(-80);
    expect(activeStepNumber()).toBe(1);

    // 짧은 이동이나 세로가 더 긴 이동(페이지 스크롤)은 넘기지 않는다.
    swipe(-30);
    swipe(-60, 120);
    expect(activeStepNumber()).toBe(1);
  });

  it("진행 바 칸에 포커스가 있을 때 →/←로 단계와 포커스를 옮기고 순환한다", () => {
    stubReducedMotion(false);
    spyMediaPlayback();
    render(<StepSliderSection />);

    const [first] = stepButtons();
    if (!first) throw new Error("단계 버튼이 없다");
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowRight" });
    expect(activeStepNumber()).toBe(2);
    expect(stepButtons()[1]).toHaveFocus();

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowLeft" });
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowLeft" });
    expect(activeStepNumber()).toBe(4);
    expect(stepButtons()[3]).toHaveFocus();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowRight" });
    expect(activeStepNumber()).toBe(1);
    expect(stepButtons()[0]).toHaveFocus();
  });

  it("‘재생 중’ 줄을 누르면 멈추고(영상이 끝나도 넘어가지 않는다), 다시 누르면 재생한다", () => {
    stubReducedMotion(false);
    const { play, pause } = spyMediaPlayback();
    render(<StepSliderSection />);

    expect(screen.getByRole("button", { name: /STEP 1 화면 설명 재생 중\s*— 자동 넘김 멈춤/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /자동 넘김 멈춤/ }));
    expect(pause).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /STEP 1 화면 설명 멈춤\s*— 자동 넘김 다시 시작/ })).toBeInTheDocument();
    fireEvent.ended(stepVideo());
    expect(activeStepNumber()).toBe(1);

    play.mockClear();
    fireEvent.click(screen.getByRole("button", { name: /자동 넘김 다시 시작/ }));
    expect(play).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /STEP 1 화면 설명 재생 중/ })).toBeInTheDocument();
  });

  it("화면 설명 영상이 끝나면 다음 단계로 넘어가 그 단계 영상을 재생한다", () => {
    stubReducedMotion(false);
    const { play } = spyMediaPlayback();
    render(<StepSliderSection />);

    play.mockClear();
    fireEvent.ended(stepVideo());
    expect(activeStepNumber()).toBe(2);
    expect(screen.getByText("STEP 2 · 풀이 과정 쓰기")).toBeInTheDocument();
    expect(stepVideo().getAttribute("src")).toMatch(/step-2.*\.mp4$/);
    expect(play).toHaveBeenCalled();
  });

  it("자동 재생이 거부되면(저전력 모드 등) 5초 뒤 다음 단계로 넘어간다", async () => {
    vi.useFakeTimers();
    stubReducedMotion(false);
    spyMediaPlayback("reject");
    render(<StepSliderSection />);

    await act(async () => {
      await Promise.resolve();
    });
    expect(activeStepNumber()).toBe(1);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(activeStepNumber()).toBe(2);
  });

  it("동작 줄이기 사용자에게는 재생·자동 넘김을 하지 않고, 멈춤 버튼 대신 상태 문구만 둔다", () => {
    stubReducedMotion(true);
    const { play } = spyMediaPlayback();
    render(<StepSliderSection />);

    expect(play).not.toHaveBeenCalled();
    fireEvent.ended(stepVideo());
    expect(activeStepNumber()).toBe(1);
    expect(screen.queryByRole("button", { name: /자동 넘김/ })).toBeNull();
    expect(screen.getByText("STEP 1 화면 설명 멈춤")).toBeInTheDocument();
  });

  it("단계가 바뀌면 재생 막대를 0%로 되돌린다", () => {
    stubReducedMotion(false);
    spyMediaPlayback();
    render(<StepSliderSection />);

    const video = stepVideo();
    Object.defineProperty(video, "duration", { configurable: true, value: 4 });
    Object.defineProperty(video, "currentTime", { configurable: true, value: 2 });
    fireEvent.timeUpdate(video);
    expect(playbackBar().style.width).toBe("50%");

    fireEvent.click(stepButtons()[1] as HTMLElement);
    expect(playbackBar().style.width).toBe("0%");
  });
});
