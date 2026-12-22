import { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ProblemInputContext,
  type ProblemInputContextValue,
} from "../../../features/problem-input/ProblemInputContext";
import type { PreparePhotoResult } from "../../../features/problem-input/preparePhotoForUpload";
import { dispatchTrustedClick } from "../../../test/dispatchTrustedClick";
import { createProblemInputContextValue as createContextValue } from "../../../test/problemInputContextValue";
import { SolvePencilcanvasPage } from "./SolvePencilcanvasPage";

// 사진 업로드(INPUT-4)의 실제 디코딩/캔버스 인코딩은 jsdom에서 불가능하므로 검증+정규화 단계를 모킹한다.
const { mockPreparePhoto } = vi.hoisted(() => ({
  mockPreparePhoto: vi.fn<(file: File) => Promise<PreparePhotoResult>>(),
}));
vi.mock("../../../features/problem-input/preparePhotoForUpload", () => ({
  preparePhotoForUpload: (file: File) => mockPreparePhoto(file),
}));

// 402 결제 유도 팝업은 크레딧 미리보기도 함께 부른다(BILL-12A·12D) — 크레딧 스위치 꺼짐으로 즉시 응답해 기존 BILL-2 형태를 유지한다.
vi.mock("../../../shared/api/billingCredits", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../shared/api/billingCredits")>()),
  fetchCreditCheckoutPreview: () => Promise.resolve({ available: false }),
}));
// 402 결제 유도 팝업(`SubscriptionRequiredModal`)이 부르는 결제 미리보기 — 결제 닫힘으로 즉시 응답해 3초 대기 없이
// CTA 없는 닫힘 형태로 곧바로 뜨게 한다(이 파일의 다른 테스트는 팝업을 띄우지 않으므로 영향 없음).
vi.mock("../../../shared/api/billingCheckout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../shared/api/billingCheckout")>()),
  fetchCheckoutPreview: () => Promise.resolve({ available: false }),
}));

// NOTICE-1: 페이지가 `useAuth`로 사용자 id를 받는다 — 이 파일은 AuthProvider 없이 화면만 렌더링하므로 비로그인 값으로 대신한다
// (고지 팝업 검증은 `app/legalNotice.integration.test.tsx`).
vi.mock("../../../features/auth/useAuth", () => ({
  useAuth: () => ({
    status: "authenticated",
    user: null,
    holdPublicRedirect: false,
    setHoldPublicRedirect: () => {},
    isPasswordRecovery: false,
    setIsPasswordRecovery: () => {},
  }),
}));

interface MockContext2D {
  fillStyle: string;
  globalCompositeOperation: string;
  setTransform: (...args: number[]) => void;
  clearRect: (...args: number[]) => void;
  fillRect: (...args: number[]) => void;
  translate: (...args: number[]) => void;
  drawImage: (...args: unknown[]) => void;
  fill: () => void;
}

function createMockContext(): MockContext2D {
  return {
    fillStyle: "",
    globalCompositeOperation: "source-over",
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    translate: vi.fn(),
    drawImage: vi.fn(),
    fill: vi.fn(),
  };
}

/**
 * stage-qa-agent CONDITIONAL PASS(MEDIUM) 재현 시나리오 전용 테스트 하니스. WORK 단계 →
 * "새 문제 풀기"(`startNewProblem()`, 같은 라우트로 `navigate`해 리마운트 없이 `isWorkStage`만
 * `false`→`true`로 왕복) → 완전히 새로운 문제로 다시 WORK 단계 진입까지, 실제
 * `ProblemInputProvider`를 재구현하지 않고 이 페이지가 소비하는 필드만 최소한으로 흉내 낸다
 * (`RequireProblemInputGuard.test.tsx`와 동일한 패턴).
 */
function Harness() {
  const [problemId, setProblemId] = useState<string | null>("problem-1");
  const [recognizedText, setRecognizedText] = useState<string | null>("1+1=?");
  // "새 문제 풀기" 세그먼트가 보이려면 `diagnoseStatus`(또는 `solveStatus`)가 `success`여야 한다
  // (`shared/lib/solve/actionBarState`) — 실제로는 진단 성공 직후 landscape로 곧장 navigate하기
  // 전의 아주 짧은 순간에만 이 상태가 pencilcanvas 화면에 존재하지만, 그 순간에도 이 페이지의
  // state 리셋 로직은 동일하게 적용돼야 하므로 그 순간을 고정해 재현한다.
  const [diagnoseStatus, setDiagnoseStatus] = useState<ProblemInputContextValue["diagnoseStatus"]>(
    "success",
  );

  const value = createContextValue({
    hasProblemInput: true,
    problemId,
    recognizedText,
    diagnoseStatus,
    startNewProblem: () => {
      setProblemId(null);
      setRecognizedText(null);
      setDiagnoseStatus("idle");
    },
    recognizeOnly: () => {
      setProblemId("problem-2");
      setRecognizedText("2+2=?");
      return Promise.resolve("problem-2");
    },
  });

  return (
    <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
      <ProblemInputContext.Provider value={value}>
        <Routes>
          <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
        </Routes>
      </ProblemInputContext.Provider>
    </MemoryRouter>
  );
}

describe("SolvePencilcanvasPage — RecognizedChip 위치 고정(오너 iPad 실기기 보고 수정)", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () => createMockContext() as unknown as CanvasRenderingContext2D,
    );
  });

  it("WORK 단계에서 토글 버튼을 누르면 같은 DOM 노드가 유지되며(언마운트/재마운트 없음) 포커스를 잃지 않는다", async () => {
    render(<Harness />);

    const toggle = await screen.findByRole("button", { name: "인식된 문제 확대" });
    toggle.focus();
    expect(toggle).toHaveFocus();

    fireEvent.click(toggle);

    // 축소/확장 상태가 항상 같은 위치에 렌더링되므로, 토글 후에도 같은 DOM 노드가 그대로 유지된다
    // (별도의 autoFocus 없이도 포커스가 자연히 이어진다).
    const expandedToggle = await screen.findByRole("button", { name: "인식된 문제 축소" });
    expect(expandedToggle).toBe(toggle);
    expect(expandedToggle).toHaveFocus();
  });

  it("WORK 단계에서 '새 문제 풀기'로 나갔다가 새 문제로 다시 WORK 단계에 진입하면, 새로 마운트된 토글 버튼이 포커스를 가로채지 않는다", async () => {
    render(<Harness />);

    const firstToggle = await screen.findByRole("button", { name: "인식된 문제 확대" });
    fireEvent.click(firstToggle);
    await screen.findByRole("button", { name: "인식된 문제 축소" });

    // "새 문제 풀기" 클릭 — `isWorkStage`가 false로 바뀌지만 같은 라우트로 navigate하므로 페이지
    // 컴포넌트는 리마운트되지 않는다.
    fireEvent.click(screen.getByRole("button", { name: "새 문제 풀기" }));

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /인식된 문제/ })).not.toBeInTheDocument(),
    );

    // 완전히 새로운 문제를 인식해 다시 WORK 단계로 진입한다 — 이번에는 토글을 누르지 않았다.
    fireEvent.click(screen.getByRole("button", { name: "문제 인식하기" }));

    const newToggle = await screen.findByRole("button", { name: "인식된 문제 확대" });
    expect(newToggle).not.toHaveFocus();
  });

  it("RecognizedChip은 PenRail 그룹 우측이 아니라 화면 상단 중앙 고정 컨테이너에 렌더링된다(design-agent Figma 재조회 확정 — `267:607`/`38:21` 두 프레임 모두 동일 좌표로 화면 중앙 배치, 오너가 iPad 실기기에서 PenRail 우측 고정안을 철회 요청)", async () => {
    render(<Harness />);

    const badge = await screen.findByText("인식됨");
    const container = badge.closest("div[class*='top-[90px]']");
    expect(container).not.toBeNull();
    // PenRail 그룹 우측을 측정해 넘기던 인라인 `left` style이 완전히 제거되고, 다른 상단 중앙
    // 요소(ProblemCard/EmptyStateHint 컨테이너)와 동일한 `inset-x-0 + mx-auto` 패턴으로 화면
    // 상단 중앙에 고정된다.
    expect(container).toHaveClass("absolute");
    expect(container).toHaveClass("inset-x-0");
    expect(container).toHaveClass("top-[90px]");
    expect(container).toHaveClass("mx-auto");
    expect(container).not.toHaveAttribute("style");
  });
});

describe("SolvePencilcanvasPage — 진단(diagnose) 중 로딩 표시 유지(오너 실기기 보고 수정)", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () => createMockContext() as unknown as CanvasRenderingContext2D,
    );
  });

  /**
   * "봐 주세요" 1클릭이 recognizeWork→diagnose를 순서대로 실행하는 동안(오너 확정 흐름,
   * /solve/landscape로 이동하기 전까지 이 화면에 머무른다) recognizeWork가 끝나고 diagnose가
   * 끝날 때까지 로딩 표시가 없어 멈춘 것처럼 보이던 버그를 재현·검증한다.
   */
  it("recognizeWorkStatus가 success로 바뀐 뒤에도 diagnoseStatus가 loading이면 로딩 표시가 계속 보인다", () => {
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <ProblemInputContext.Provider
          value={createContextValue({
            hasProblemInput: true,
            problemId: "problem-1",
            recognizedText: "1+1=?",
            recognizeWorkStatus: "success",
            diagnoseStatus: "loading",
          })}
        >
          <Routes>
            <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
          </Routes>
        </ProblemInputContext.Provider>
      </MemoryRouter>,
    );

    expect(screen.getByText("진단하는 중")).toBeInTheDocument();
    expect(screen.queryByText("풀이를 인식하는 중")).not.toBeInTheDocument();
  });

  it("recognizeWorkStatus가 loading이면 '풀이를 인식하는 중'을 보여준다(기존 동작 회귀 없음)", () => {
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <ProblemInputContext.Provider
          value={createContextValue({
            hasProblemInput: true,
            problemId: "problem-1",
            recognizedText: "1+1=?",
            recognizeWorkStatus: "loading",
            diagnoseStatus: "idle",
          })}
        >
          <Routes>
            <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
          </Routes>
        </ProblemInputContext.Provider>
      </MemoryRouter>,
    );

    expect(screen.getByText("풀이를 인식하는 중")).toBeInTheDocument();
    expect(screen.queryByText("진단하는 중")).not.toBeInTheDocument();
  });
});

describe("SolvePencilcanvasPage — 하루 사용량 경고 없음(Q16, 2026-11-29 소프트 캡 제거)", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () => createMockContext() as unknown as CanvasRenderingContext2D,
    );
  });

  it("인식이 끝난 상태에서도 하루 사용량 경고 모달이 뜨지 않는다", () => {
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <ProblemInputContext.Provider
          value={createContextValue({
            hasProblemInput: true,
            problemId: "problem-1",
            recognizedText: "1+1=?",
            recognizeStatus: "success",
          })}
        >
          <Routes>
            <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
          </Routes>
        </ProblemInputContext.Provider>
      </MemoryRouter>,
    );

    expect(screen.queryByText(/오늘 문제풀이 횟수/)).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("SolvePencilcanvasPage — 에러 팝업 '인식취소' 버튼(오너 UX 확정: 확인 팝업 없이 즉시 초기화)", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () => createMockContext() as unknown as CanvasRenderingContext2D,
    );
  });

  it("INPUT 단계 인식 실패 모달에서 '인식취소'를 누르면 cancelRecognition이 호출되고 '확인'(재시도)은 그대로 유지된다", () => {
    const cancelRecognition = vi.fn();
    const resetSubmission = vi.fn();
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <ProblemInputContext.Provider
          value={createContextValue({
            recognizeStatus: "error",
            resetSubmission,
            cancelRecognition,
          })}
        >
          <Routes>
            <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
          </Routes>
        </ProblemInputContext.Provider>
      </MemoryRouter>,
    );

    expect(screen.getByText("문제를 인식하지 못했습니다")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "인식취소" }));
    expect(cancelRecognition).toHaveBeenCalledTimes(1);
    expect(resetSubmission).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "확인" }));
    expect(resetSubmission).toHaveBeenCalledTimes(1);
  });

  it("인식 실패가 연결 오류(isRecognizeConnectionError)면 오너 문구로 바뀌고 '확인'/'인식취소' 버튼은 그대로다", () => {
    const cancelRecognition = vi.fn();
    const resetSubmission = vi.fn();
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <ProblemInputContext.Provider
          value={createContextValue({
            recognizeStatus: "error",
            isRecognizeConnectionError: true,
            resetSubmission,
            cancelRecognition,
          })}
        >
          <Routes>
            <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
          </Routes>
        </ProblemInputContext.Provider>
      </MemoryRouter>,
    );

    expect(screen.getByText("연결 오류 입니다.")).toBeInTheDocument();
    expect(screen.getByText("네트웍 연결을 확인해주세요")).toBeInTheDocument();
    expect(screen.queryByText("문제를 인식하지 못했습니다")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "확인" }));
    expect(resetSubmission).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "인식취소" }));
    expect(cancelRecognition).toHaveBeenCalledTimes(1);
  });

  it("WORK 단계(재인식/진단) 실패 모달에서도 '인식취소'를 누르면 cancelRecognition이 호출되고 기존 '확인'(재시도) 동작은 그대로 유지된다", () => {
    const cancelRecognition = vi.fn();
    const resetRecognizeWork = vi.fn();
    const resetDiagnose = vi.fn();
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <ProblemInputContext.Provider
          value={createContextValue({
            hasProblemInput: true,
            problemId: "problem-1",
            recognizedText: "1+1=?",
            recognizeWorkStatus: "error",
            resetRecognizeWork,
            resetDiagnose,
            cancelRecognition,
          })}
        >
          <Routes>
            <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
          </Routes>
        </ProblemInputContext.Provider>
      </MemoryRouter>,
    );

    expect(screen.getByText("풀이를 인식하지 못했습니다")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "인식취소" }));
    expect(cancelRecognition).toHaveBeenCalledTimes(1);
    expect(resetRecognizeWork).not.toHaveBeenCalled();
    expect(resetDiagnose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "확인" }));
    expect(resetRecognizeWork).toHaveBeenCalledTimes(1);
    expect(resetDiagnose).toHaveBeenCalledTimes(1);
  });
});

describe("SolvePencilcanvasPage — RecognizedChip '인식 취소' 배선(오너 UX 결정: 인식취소 상시 배치)", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () => createMockContext() as unknown as CanvasRenderingContext2D,
    );
  });

  it("'인식 취소' 버튼을 누르면 cancelRecognition이 호출된다", () => {
    const cancelRecognition = vi.fn();
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <ProblemInputContext.Provider
          value={createContextValue({
            hasProblemInput: true,
            problemId: "problem-1",
            recognizedText: "1+1=?",
            cancelRecognition,
          })}
        >
          <Routes>
            <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
          </Routes>
        </ProblemInputContext.Provider>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "인식 취소" }));
    expect(cancelRecognition).toHaveBeenCalledTimes(1);
  });

  it("재인식(recognizeWork) 로딩 중이면 '인식 취소' 버튼이 비활성화된다", () => {
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <ProblemInputContext.Provider
          value={createContextValue({
            hasProblemInput: true,
            problemId: "problem-1",
            recognizedText: "1+1=?",
            recognizeWorkStatus: "loading",
          })}
        >
          <Routes>
            <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
          </Routes>
        </ProblemInputContext.Provider>
      </MemoryRouter>,
    );

    expect(screen.getByRole("button", { name: "인식 취소" })).toBeDisabled();
  });

  it("진단(diagnose) 로딩 중이면 '인식 취소' 버튼이 비활성화된다", () => {
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <ProblemInputContext.Provider
          value={createContextValue({
            hasProblemInput: true,
            problemId: "problem-1",
            recognizedText: "1+1=?",
            diagnoseStatus: "loading",
          })}
        >
          <Routes>
            <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
          </Routes>
        </ProblemInputContext.Provider>
      </MemoryRouter>,
    );

    expect(screen.getByRole("button", { name: "인식 취소" })).toBeDisabled();
  });

  it("재인식/진단이 모두 로딩 중이 아니면 '인식 취소' 버튼이 활성화되어 있다", () => {
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <ProblemInputContext.Provider
          value={createContextValue({
            hasProblemInput: true,
            problemId: "problem-1",
            recognizedText: "1+1=?",
            recognizeWorkStatus: "idle",
            diagnoseStatus: "idle",
          })}
        >
          <Routes>
            <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
          </Routes>
        </ProblemInputContext.Provider>
      </MemoryRouter>,
    );

    expect(screen.getByRole("button", { name: "인식 취소" })).not.toBeDisabled();
  });
});

describe("SolvePencilcanvasPage — RecognizedChip '인식 수정'/'인식 취소' 입력 모달리티 분기(Figma 플로우 조사, design-agent 2단계 handback)", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () => createMockContext() as unknown as CanvasRenderingContext2D,
    );
  });

  it("필기로 인식된 상태(lastInputType='handwriting')에서는 '인식 수정' 버튼이 렌더링되고, 클릭 시 beginRecognitionEdit만 호출되며 strokes/capturedImage는 그대로 유지된다(cancelRecognition은 호출되지 않는다)", () => {
    const cancelRecognition = vi.fn();
    const beginRecognitionEdit = vi.fn();
    const strokes: ProblemInputContextValue["strokes"] = [
      { tool: "pen", points: [{ x: 0, y: 0, pressure: 0.5 }] },
    ];
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <ProblemInputContext.Provider
          value={createContextValue({
            hasProblemInput: true,
            problemId: "problem-1",
            recognizedText: "1+1=?",
            lastInputType: "handwriting",
            strokes,
            cancelRecognition,
            beginRecognitionEdit,
          })}
        >
          <Routes>
            <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
          </Routes>
        </ProblemInputContext.Provider>
      </MemoryRouter>,
    );

    expect(screen.getByRole("button", { name: "인식 수정" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "인식 취소" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "인식 수정" }));

    expect(beginRecognitionEdit).toHaveBeenCalledTimes(1);
    expect(cancelRecognition).not.toHaveBeenCalled();
    // beginRecognitionEdit 자체는 strokes/capturedImage를 지우지 않는다(Provider 책임) — 여기서는
    // 페이지가 잘못된 초기화 함수(clearStrokes/clearCapturedImage 등)를 별도로 호출하지 않는지,
    // Provider가 넘겨준 strokes 배열 참조가 그대로인지로 간접 확인한다.
    expect(strokes).toHaveLength(1);
  });

  it("사진으로 인식된 상태(lastInputType='photo')에서는 기존처럼 '인식 취소' 버튼이 렌더링되고, 클릭 시 cancelRecognition만 호출된다(beginRecognitionEdit은 호출되지 않는다)", () => {
    const cancelRecognition = vi.fn();
    const beginRecognitionEdit = vi.fn();
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <ProblemInputContext.Provider
          value={createContextValue({
            hasProblemInput: true,
            problemId: "problem-1",
            recognizedText: "1+1=?",
            lastInputType: "photo",
            cancelRecognition,
            beginRecognitionEdit,
          })}
        >
          <Routes>
            <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
          </Routes>
        </ProblemInputContext.Provider>
      </MemoryRouter>,
    );

    expect(screen.getByRole("button", { name: "인식 취소" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "인식 수정" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "인식 취소" }));

    expect(cancelRecognition).toHaveBeenCalledTimes(1);
    expect(beginRecognitionEdit).not.toHaveBeenCalled();
  });
});

describe("SolvePencilcanvasPage — RecognizedProblemPopup '인식취소' 배선(오너 UX 결정)", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () => createMockContext() as unknown as CanvasRenderingContext2D,
    );
  });

  it("사진 인식 직후 팝업에서 '인식취소'를 누르면 cancelRecognition이 호출된다", async () => {
    const cancelRecognition = vi.fn();
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <ProblemInputContext.Provider
          value={createContextValue({
            hasProblemInput: true,
            capturedImage: { blob: new Blob(), previewUrl: "blob:test-preview" },
            recognizeOnly: () => Promise.resolve("problem-1"),
            cancelRecognition,
          })}
        >
          <Routes>
            <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
          </Routes>
        </ProblemInputContext.Provider>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "문제 인식하기" }));

    fireEvent.click(await screen.findByRole("button", { name: "인식취소" }));
    expect(cancelRecognition).toHaveBeenCalledTimes(1);
  });

  /**
   * 실기기 회귀 재현: 인식이 제대로 안 된 상태(예: 빈 텍스트로 인식됨)에서 이 팝업의 "인식취소"를
   * 누르면 `cancelRecognition()`이 `capturedImage`/`recognizedText`/`problemId` 등 Provider
   * state는 비우지만, 팝업의 열림/닫힘을 제어하는 이 페이지 전용 로컬 state
   * (`isRecognizedPreviewOpen`)는 건드리지 않는다 — 이 state를 함께 닫지 않으면
   * `recognizedText`가 빈 채로 팝업이 다시 렌더링되어, 사용자 눈에는 "인식취소"를 눌러도 멈춘
   * 빈 팝업만 남는 것처럼 보인다. 이 하니스는 실제 `ProblemInputProvider`의 `cancelRecognition`과
   * 동일하게 Provider state(`recognizedText`/`capturedImage`)를 초기화하는 최소 재현이다.
   */
  it("인식이 비정상(빈 텍스트)인 상태에서 '인식취소'를 누르면 팝업 자체가 화면에서 사라진다(실기기 회귀 재현)", async () => {
    function CancelClosesPopupHarness() {
      const [recognizedText, setRecognizedText] = useState<string | null>("");
      const [capturedImage, setCapturedImage] = useState<{
        blob: Blob;
        previewUrl: string;
      } | null>({ blob: new Blob(), previewUrl: "blob:test-preview" });

      const value = createContextValue({
        hasProblemInput: true,
        capturedImage,
        recognizedText,
        recognizeOnly: () => Promise.resolve("problem-1"),
        cancelRecognition: () => {
          setRecognizedText(null);
          setCapturedImage(null);
        },
      });

      return (
        <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
          <ProblemInputContext.Provider value={value}>
            <Routes>
              <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
            </Routes>
          </ProblemInputContext.Provider>
        </MemoryRouter>
      );
    }

    render(<CancelClosesPopupHarness />);

    fireEvent.click(screen.getByRole("button", { name: "문제 인식하기" }));

    expect(await screen.findByText("문제가 인식 되었습니다")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "인식취소" }));

    // 팝업이 즉시 닫혀야 한다 — `recognizedText`가 비워진 채로 팝업이 다시 뜨는(빈 팝업) 회귀가
    // 없어야 한다.
    await waitFor(() => {
      expect(screen.queryByText("문제가 인식 되었습니다")).not.toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: "인식취소" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "계속하기" })).not.toBeInTheDocument();
  });
});

describe("SolvePencilcanvasPage — ProblemCard/EmptyStateHint 컨테이너 데드존 수정(P0, iPad 실기기 보고)", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () => createMockContext() as unknown as CanvasRenderingContext2D,
    );
  });

  it("problemCardData===null(안내 문구만 보이는 초기 상태)에서는 컨테이너가 pointer-events-none이라 뒤의 캔버스가 펜 입력을 받을 수 있다", () => {
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <ProblemInputContext.Provider value={createContextValue()}>
          <Routes>
            <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
          </Routes>
        </ProblemInputContext.Provider>
      </MemoryRouter>,
    );

    // EmptyStateHint 전용 래퍼는 더 이상 `top-[90px]`가 아니라 세로 중앙(`top-1/2`)이다(오너
    // 실기기 피드백 + Figma 재실측, 2026-09 — `InputModeToggle`과 겹쳐 보이던 회귀 수정).
    const hint = screen.getByText("문제집을 사진으로 찍어서 올리세요");
    const containerEl = hint.closest("div[class*='top-1/2']");
    expect(containerEl).not.toBeNull();
    expect(containerEl).toHaveClass("pointer-events-none");
    expect(containerEl).not.toHaveClass("pointer-events-auto");
    expect(containerEl).toHaveClass("-translate-y-1/2");
    expect(containerEl?.className).not.toContain("top-[90px]");
  });

  it("problemCardData!==null(사진 업로드 후 ProblemCard가 보이는 상태)에서는 컨테이너가 pointer-events-auto로 돌아와 카드 스크롤/탭이 정상 동작한다", () => {
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <ProblemInputContext.Provider
          value={createContextValue({
            capturedImage: { blob: new Blob(), previewUrl: "blob:test-preview" },
          })}
        >
          <Routes>
            <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
          </Routes>
        </ProblemInputContext.Provider>
      </MemoryRouter>,
    );

    const image = screen.getByAltText("촬영한 문제");
    const containerEl = image.closest("div[class*='overflow-y-auto']");
    expect(containerEl).not.toBeNull();
    expect(containerEl).toHaveClass("pointer-events-auto");
    expect(containerEl).not.toHaveClass("pointer-events-none");
  });

  it("ProblemCard 래퍼는 토글 래퍼와 같은 세로 흐름 컨테이너에서 토글 바로 다음 형제로 와서 입력 버튼을 가리지 않는다(2026-10 겹침 회귀 방지)", () => {
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <ProblemInputContext.Provider
          value={createContextValue({
            capturedImage: { blob: new Blob(), previewUrl: "blob:test-preview" },
          })}
        >
          <Routes>
            <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
          </Routes>
        </ProblemInputContext.Provider>
      </MemoryRouter>,
    );

    const toggleWrapper = screen
      .getByRole("button", { name: "사진으로 문제 인식" })
      .closest("[data-canvas-occluder]");
    const cardWrapper = screen.getByAltText("촬영한 문제").closest("[data-canvas-occluder]");
    expect(toggleWrapper).not.toBeNull();
    expect(cardWrapper).not.toBeNull();

    // 같은 부모(세로 흐름 컨테이너)에서 토글 → 카드 순서의 인접 형제.
    const flowContainer = toggleWrapper?.parentElement;
    expect(cardWrapper?.parentElement).toBe(flowContainer);
    expect(toggleWrapper?.nextElementSibling).toBe(cardWrapper);
    expect(flowContainer).toHaveClass(
      "pointer-events-none",
      "absolute",
      "inset-x-0",
      "top-[78px]",
      // 아래로도 ActionBar 하단 여백(기존 ActionBar 래퍼 bottom 값)에 고정된다.
      "bottom-[calc(env(safe-area-inset-bottom)+40px)]",
      "z-10",
      "flex",
      "flex-col",
      "items-center",
      "gap-[12px]",
    );
    expect(flowContainer).not.toHaveAttribute("data-canvas-occluder");

    // 토글 래퍼는 메뉴가 카드 위에 그려지도록 relative z-[1].
    expect(toggleWrapper).toHaveClass("pointer-events-auto", "relative", "z-[1]");

    // 카드 래퍼는 독자적인 absolute top-[90px] 배치나 고정 max-h 없이, 토글과 ActionBar 사이에
    // 남은 공간만 쓰고(min-h-0) 넘치면 스크롤한다(세로가 짧은 뷰포트에서 ActionBar와 겹침 방지).
    expect(cardWrapper).toHaveClass("pointer-events-auto", "w-[448px]", "min-h-0", "overflow-y-auto");
    expect(cardWrapper?.className).not.toContain("top-[90px]");
    expect(cardWrapper?.className).not.toContain("absolute");
    expect(cardWrapper?.className).not.toContain("max-h-");

    // ActionBar 래퍼는 같은 컨테이너의 마지막 형제로 맨 아래(mt-auto)에 놓이고 줄어들지 않는다.
    const actionBarWrapper = screen
      .getByRole("button", { name: "문제 인식하기" })
      .closest("[data-canvas-occluder]");
    expect(actionBarWrapper?.parentElement).toBe(flowContainer);
    expect(flowContainer?.lastElementChild).toBe(actionBarWrapper);
    expect(cardWrapper?.nextElementSibling).toBe(actionBarWrapper);
    expect(actionBarWrapper).toHaveClass("pointer-events-auto", "mt-auto", "shrink-0");
    expect(actionBarWrapper?.className).not.toContain("absolute");
  });

  it("WORK 단계에서도 ActionBar는 같은 하단 고정 컨테이너의 유일한 자식으로 같은 위치에 렌더링된다", () => {
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <ProblemInputContext.Provider
          value={createContextValue({ hasProblemInput: true, problemId: "problem-1" })}
        >
          <Routes>
            <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
          </Routes>
        </ProblemInputContext.Provider>
      </MemoryRouter>,
    );

    const actionBarWrapper = screen
      .getByRole("button", { name: "아직 못 풀겠어요" })
      .closest("[data-canvas-occluder]");
    const flowContainer = actionBarWrapper?.parentElement;
    expect(flowContainer).toHaveClass("bottom-[calc(env(safe-area-inset-bottom)+40px)]", "pointer-events-none");
    expect(flowContainer?.children).toHaveLength(1);
  });
});

describe("SolvePencilcanvasPage — 필기 시작 시 EmptyStateHint 숨김(오너 실기기 피드백: 필기를 방해하지 않도록)", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () => createMockContext() as unknown as CanvasRenderingContext2D,
    );
  });

  it("strokes가 비어 있으면(필기 전) EmptyStateHint가 보인다", () => {
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <ProblemInputContext.Provider value={createContextValue({ strokes: [] })}>
          <Routes>
            <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
          </Routes>
        </ProblemInputContext.Provider>
      </MemoryRouter>,
    );

    expect(screen.getByText("문제집을 사진으로 찍어서 올리세요")).toBeInTheDocument();
  });

  it("strokes가 채워지면(필기 시작) EmptyStateHint가 사라져 캔버스를 가리지 않는다", () => {
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <ProblemInputContext.Provider
          value={createContextValue({
            strokes: [{ tool: "pen", points: [{ x: 0, y: 0, pressure: 0.5 }] }],
          })}
        >
          <Routes>
            <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
          </Routes>
        </ProblemInputContext.Provider>
      </MemoryRouter>,
    );

    expect(screen.queryByText("문제집을 사진으로 찍어서 올리세요")).not.toBeInTheDocument();
  });
});

/** `screen.getByText`의 기본 normalizer는 연속 공백을 하나로 합치고 앞뒤 공백을 trim한다 — Figma
 *  원문의 의도적인 이중 공백/trailing 공백을 정확히 검증하려면 normalizer를 끄고 element의
 *  `textContent`를 원문 그대로 비교해야 한다. */
function getByExactText(text: string) {
  return screen.getByText((_content, element) => element?.textContent === text);
}

describe("SolvePencilcanvasPage — 사진/필기 입력 토글(InputModeToggle, Figma 342-833, 오너 UX 결정)", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () => createMockContext() as unknown as CanvasRenderingContext2D,
    );
  });

  it("INPUT 단계 기본값은 '사진으로 문제 인식'이 선택되어 있고 사진 전용 안내 문구를 보여준다", () => {
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <ProblemInputContext.Provider value={createContextValue()}>
          <Routes>
            <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
          </Routes>
        </ProblemInputContext.Provider>
      </MemoryRouter>,
    );

    expect(screen.getByRole("button", { name: "사진으로 문제 인식" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.queryByRole("button", { name: "카메라로 문제인식" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "사진 업로드" })).not.toBeInTheDocument();
    expect(getByExactText("문제집을 사진으로 찍어서 올리세요")).toBeInTheDocument();
    expect(
      getByExactText(
        '한문제씩 사진 안에 문제 내용이 모두 들어오게 찍고  하단에 "문제인식하기" 버튼을 눌러 주세요',
      ),
    ).toBeInTheDocument();
  });

  it("'사진으로 문제 인식'만 누르면 /camera로 이동하지 않고 메뉴만 열린다", () => {
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <ProblemInputContext.Provider value={createContextValue()}>
          <Routes>
            <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
            <Route path="/camera" element={<div>CameraPage</div>} />
          </Routes>
        </ProblemInputContext.Provider>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "사진으로 문제 인식" }));

    expect(screen.queryByText("CameraPage")).not.toBeInTheDocument();
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "사진 보관함",
      "사진 찍기",
    ]);
  });

  it("'사진으로 문제 인식' → 메뉴 '사진 찍기'를 고르면 실제 라우터를 통해 /camera로 이동한다", () => {
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <ProblemInputContext.Provider value={createContextValue()}>
          <Routes>
            <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
            <Route path="/camera" element={<div>CameraPage</div>} />
          </Routes>
        </ProblemInputContext.Provider>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "사진으로 문제 인식" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "사진 찍기" }));

    expect(screen.getByText("CameraPage")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "사진으로 문제 인식" })).not.toBeInTheDocument();
  });

  it("'필기로 문제 인식'을 누르면 /camera로 이동하지 않고 EmptyStateHint 문구가 필기 전용으로 바뀐다", () => {
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <ProblemInputContext.Provider value={createContextValue()}>
          <Routes>
            <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
            <Route path="/camera" element={<div>CameraPage</div>} />
          </Routes>
        </ProblemInputContext.Provider>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "필기로 문제 인식" }));

    expect(screen.queryByText("CameraPage")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "필기로 문제 인식" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(getByExactText("문제를 펜으로 쓰면 인식 할 수 있습니다.  ")).toBeInTheDocument();
    expect(
      getByExactText(
        '한문제씩 또박또박 써주시면 인식이 더 잘 될 수 있어요. 다 쓴 후 "문제 인식하기"버튼을 눌러 주세요',
      ),
    ).toBeInTheDocument();
  });

  it("필기 모드에서 메뉴를 열었다가 Escape로 닫으면 필기 모드가 유지된다", () => {
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <ProblemInputContext.Provider value={createContextValue()}>
          <Routes>
            <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
          </Routes>
        </ProblemInputContext.Provider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "필기로 문제 인식" }));

    fireEvent.click(screen.getByRole("button", { name: "사진으로 문제 인식" }));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "필기로 문제 인식" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("WORK 단계(problemId 있음)에서는 InputModeToggle이 렌더링되지 않는다", () => {
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <ProblemInputContext.Provider
          value={createContextValue({ hasProblemInput: true, problemId: "problem-1" })}
        >
          <Routes>
            <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
          </Routes>
        </ProblemInputContext.Provider>
      </MemoryRouter>,
    );

    expect(
      screen.queryByRole("button", { name: "사진으로 문제 인식" }),
    ).not.toBeInTheDocument();
  });
});

/** 실제 Provider 없이 `capturedImage`만 상태로 흉내 내는 하니스 — 업로드 성공 후 토글/문제 카드 반영을
 *  검증한다(`setCapturedImage`/`clearCapturedImage`가 이 상태를 바꾼다). */
function UploadHarness({
  onSetCapturedImage,
  onClearCapturedImage,
}: {
  onSetCapturedImage?: (blob: Blob) => void;
  onClearCapturedImage?: () => void;
}) {
  const [capturedImage, setImage] = useState<ProblemInputContextValue["capturedImage"]>(null);
  const value = createContextValue({
    capturedImage,
    hasProblemInput: capturedImage !== null,
    setCapturedImage: (blob) => {
      onSetCapturedImage?.(blob);
      setImage({ blob, previewUrl: "blob:uploaded-preview" });
    },
    clearCapturedImage: () => {
      onClearCapturedImage?.();
      setImage(null);
    },
  });
  return (
    <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
      <ProblemInputContext.Provider value={value}>
        <Routes>
          <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
          <Route path="/camera" element={<div>CameraPage</div>} />
        </Routes>
      </ProblemInputContext.Provider>
      {/* 인식 취소 등 외부 요인으로 사진이 지워지는 상황을 재현한다. */}
      <button type="button" onClick={() => setImage(null)}>
        외부-사진-삭제
      </button>
    </MemoryRouter>
  );
}

function pickFile(files: File[]) {
  const input = screen.getByTestId("photo-upload-input");
  Object.defineProperty(input, "files", { value: files, configurable: true });
  fireEvent.change(input);
}

/** "사진으로 문제 인식" → 메뉴 "사진 보관함" 경로로 파일 선택 창을 연다. */
function openLibraryFromMenu() {
  fireEvent.click(screen.getByRole("button", { name: "사진으로 문제 인식" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "사진 보관함" }));
}

describe("SolvePencilcanvasPage — 사진 보관함 업로드(INPUT-4, '사진으로 문제 인식' 메뉴)", () => {
  beforeEach(() => {
    mockPreparePhoto.mockReset();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () => createMockContext() as unknown as CanvasRenderingContext2D,
    );
  });

  // `HTMLInputElement.prototype.click` spy가 테스트 간 호출 횟수를 누적하지 않도록 복원한다.
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const photoFile = () => new File(["x"], "a.jpg", { type: "image/jpeg" });

  it("메뉴의 '사진 보관함'은 그 탭 핸들러 안에서 동기적으로 파일 input을 1회 열고, /camera로 이동하지 않으며 모드도 바꾸지 않는다", () => {
    const clickSpy = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => undefined);
    render(<UploadHarness />);
    fireEvent.click(screen.getByRole("button", { name: "필기로 문제 인식" }));

    fireEvent.click(screen.getByRole("button", { name: "사진으로 문제 인식" }));
    // 메뉴를 여는 것만으로는 선택 창이 열리지 않는다.
    expect(clickSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("menuitem", { name: "사진 보관함" }));

    // fireEvent.click은 동기 디스패치이므로 바로 다음 줄에서 이미 호출돼 있어야 한다(await 없음).
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(clickSpy.mock.contexts[0]).toBe(screen.getByTestId("photo-upload-input"));
    expect(screen.queryByText("CameraPage")).not.toBeInTheDocument();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    // 선택 창을 취소한 것과 같은 상태 — 이전 모드(필기)가 유지된다.
    expect(screen.getByRole("button", { name: "필기로 문제 인식" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("파일 input은 capture 없이 image/*만 받는다", () => {
    render(<UploadHarness />);

    const input = screen.getByTestId("photo-upload-input");
    expect(input).toHaveAttribute("accept", "image/*");
    expect(input).not.toHaveAttribute("capture");
  });

  it("사진을 고르면 setCapturedImage가 호출되고 '사진으로 문제 인식'이 선택되며 문제 카드에 표시된다(자동 인식 없음)", async () => {
    const jpeg = new Blob(["j"], { type: "image/jpeg" });
    mockPreparePhoto.mockResolvedValue({ ok: true, blob: jpeg });
    vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => undefined);
    const onSetCapturedImage = vi.fn();
    render(<UploadHarness onSetCapturedImage={onSetCapturedImage} />);
    fireEvent.click(screen.getByRole("button", { name: "필기로 문제 인식" }));

    openLibraryFromMenu();
    pickFile([photoFile()]);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "사진으로 문제 인식" })).toHaveAttribute(
        "aria-pressed",
        "true",
      ),
    );
    expect(onSetCapturedImage).toHaveBeenCalledWith(jpeg);
    expect(screen.getByAltText("촬영한 문제")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "문제 인식하기" })).toBeEnabled();
    expect(screen.queryByText("CameraPage")).not.toBeInTheDocument();
  });

  it("처리 중에는 '사진을 불러오는 중' 로딩 표시가 나타났다 사라진다", async () => {
    let resolvePrepare!: (result: PreparePhotoResult) => void;
    mockPreparePhoto.mockReturnValue(
      new Promise<PreparePhotoResult>((resolve) => {
        resolvePrepare = resolve;
      }),
    );
    render(<UploadHarness />);

    pickFile([photoFile()]);

    expect(await screen.findByText("사진을 불러오는 중")).toBeInTheDocument();
    resolvePrepare({ ok: true, blob: new Blob(["j"]) });
    await waitFor(() => expect(screen.queryByText("사진을 불러오는 중")).not.toBeInTheDocument());
  });

  it("처리 중에는 토글이 disabled라 메뉴가 열리지 않고 필기도 선택되지 않아, 곧 도착할 사진이 마지막 선택을 뒤집지 않는다", async () => {
    let resolvePrepare!: (result: PreparePhotoResult) => void;
    mockPreparePhoto.mockReturnValue(
      new Promise<PreparePhotoResult>((resolve) => {
        resolvePrepare = resolve;
      }),
    );
    const onClearCapturedImage = vi.fn();
    render(<UploadHarness onClearCapturedImage={onClearCapturedImage} />);

    pickFile([photoFile()]);
    await screen.findByText("사진을 불러오는 중");

    expect(screen.getByRole("button", { name: "사진으로 문제 인식" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "필기로 문제 인식" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "사진으로 문제 인식" }));
    fireEvent.click(screen.getByRole("button", { name: "필기로 문제 인식" }));

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(onClearCapturedImage).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "필기로 문제 인식" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    resolvePrepare({ ok: true, blob: new Blob(["j"]) });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "사진으로 문제 인식" })).toBeEnabled(),
    );
    expect(screen.getByRole("button", { name: "사진으로 문제 인식" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("선택 창을 취소하면(files 없음) 아무 변화도 없다", () => {
    const onSetCapturedImage = vi.fn();
    render(<UploadHarness onSetCapturedImage={onSetCapturedImage} />);

    pickFile([]);

    expect(mockPreparePhoto).not.toHaveBeenCalled();
    expect(onSetCapturedImage).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "사진으로 문제 인식" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it.each([
    ["not-image", "사진 파일만 올릴 수 있어요. 다른 파일을 선택해 주세요."],
    ["decode-failed", "사진을 읽을 수 없어요. 다른 사진을 선택해 주세요."],
    ["too-large", "사진 용량이 너무 커요. 더 작은 사진을 선택해 주세요."],
  ] as const)("%s 오류면 안내 모달을 띄우고 기존 입력/모드를 유지하며 확인으로 닫힌다", async (kind, message) => {
    mockPreparePhoto.mockResolvedValue({ ok: false, kind });
    const onSetCapturedImage = vi.fn();
    render(<UploadHarness onSetCapturedImage={onSetCapturedImage} />);
    fireEvent.click(screen.getByRole("button", { name: "필기로 문제 인식" }));

    pickFile([photoFile()]);

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent(message);
    expect(onSetCapturedImage).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "필기로 문제 인식" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    fireEvent.click(screen.getByRole("button", { name: "확인" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("사진이 있는 상태에서 '필기로 문제 인식'을 누르면 clearCapturedImage가 호출되어 사진이 지워진다", async () => {
    mockPreparePhoto.mockResolvedValue({ ok: true, blob: new Blob(["j"]) });
    const onClearCapturedImage = vi.fn();
    render(<UploadHarness onClearCapturedImage={onClearCapturedImage} />);
    pickFile([photoFile()]);
    await screen.findByAltText("촬영한 문제");

    fireEvent.click(screen.getByRole("button", { name: "필기로 문제 인식" }));

    expect(onClearCapturedImage).toHaveBeenCalledTimes(1);
    expect(screen.queryByAltText("촬영한 문제")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "필기로 문제 인식" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("사진이 없을 때 '필기로 문제 인식'을 눌러도 clearCapturedImage를 호출하지 않는다", () => {
    const onClearCapturedImage = vi.fn();
    render(<UploadHarness onClearCapturedImage={onClearCapturedImage} />);

    fireEvent.click(screen.getByRole("button", { name: "필기로 문제 인식" }));

    expect(onClearCapturedImage).not.toHaveBeenCalled();
  });

  it("업로드 후 사진이 외부에서 지워져도(예: 인식 취소) '사진으로 문제 인식' 선택이 유지된다", async () => {
    mockPreparePhoto.mockResolvedValue({ ok: true, blob: new Blob(["j"]) });
    render(<UploadHarness />);
    pickFile([photoFile()]);
    await screen.findByAltText("촬영한 문제");

    fireEvent.click(screen.getByRole("button", { name: "외부-사진-삭제" }));

    expect(screen.queryByAltText("촬영한 문제")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "사진으로 문제 인식" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "필기로 문제 인식" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("이미 사진이 올라간 상태에서도 메뉴 '사진 보관함'은 항상 선택 창을 다시 연다", async () => {
    mockPreparePhoto.mockResolvedValue({ ok: true, blob: new Blob(["j"]) });
    const clickSpy = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => undefined);
    render(<UploadHarness />);
    pickFile([photoFile()]);
    await screen.findByAltText("촬영한 문제");

    openLibraryFromMenu();

    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  it("사진이 올라간 상태에서 메뉴를 열면 메뉴가 문제 카드보다 위 레이어(토글 래퍼 z-[1])에 렌더링된다", async () => {
    mockPreparePhoto.mockResolvedValue({ ok: true, blob: new Blob(["j"]) });
    render(<UploadHarness />);
    pickFile([photoFile()]);
    await screen.findByAltText("촬영한 문제");

    fireEvent.click(screen.getByRole("button", { name: "사진으로 문제 인식" }));

    const menu = screen.getByRole("menu");
    const toggleWrapper = screen
      .getByRole("button", { name: "사진으로 문제 인식" })
      .closest("[data-canvas-occluder]");
    expect(toggleWrapper).toContainElement(menu);
    expect(toggleWrapper).toHaveClass("relative", "z-[1]");
  });
});

describe("SolvePencilcanvasPage — 사진 메뉴가 열린 동안 바깥 탭 흡수(QA)", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () => createMockContext() as unknown as CanvasRenderingContext2D,
    );
  });

  function renderWithMenuOpen(overrides: Partial<ProblemInputContextValue> = {}) {
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <ProblemInputContext.Provider value={createContextValue(overrides)}>
          <Routes>
            <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
            <Route path="/camera" element={<div>CameraPage</div>} />
          </Routes>
        </ProblemInputContext.Provider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "사진으로 문제 인식" }));
    expect(screen.getByRole("menu")).toBeInTheDocument();
  }

  it("메뉴를 연 뒤 scrim(캔버스 위)을 탭하면 메뉴만 닫히고 획은 커밋되지 않는다", () => {
    const commitStroke = vi.fn();
    renderWithMenuOpen({ commitStroke });

    const scrim = screen.getByTestId("action-menu-scrim");
    // scrim은 화면 전체를 덮는 고정 레이어이며, 캔버스 잉크 가림 표식이 아니다.
    expect(scrim).toHaveClass("fixed", "h-dvh");
    expect(scrim).not.toHaveAttribute("data-canvas-occluder");
    fireEvent.pointerDown(scrim, { pointerId: 1, pointerType: "pen", clientX: 300, clientY: 400 });
    fireEvent.pointerUp(scrim, { pointerId: 1, pointerType: "pen", clientX: 300, clientY: 400 });
    dispatchTrustedClick(scrim);

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(commitStroke).not.toHaveBeenCalled();
    expect(screen.queryByText("CameraPage")).not.toBeInTheDocument();
  });

  it("메뉴가 열린 채 ActionBar '문제 인식하기'를 탭하면 메뉴만 닫히고 인식은 실행되지 않는다", () => {
    const recognizeOnly = vi.fn(() => Promise.resolve(null));
    renderWithMenuOpen({
      capturedImage: { blob: new Blob(), previewUrl: "blob:test-preview" },
      hasProblemInput: true,
      recognizeOnly,
    });
    const recognizeButton = screen.getByRole("button", { name: "문제 인식하기" });
    expect(recognizeButton).toBeEnabled();

    // 실제 사용자 탭과 같은 신뢰된 click(jsdom의 fireEvent는 isTrusted=false라 차단 대상이 아니다).
    const notCanceled = dispatchTrustedClick(recognizeButton);

    expect(notCanceled).toBe(false);
    expect(recognizeOnly).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    // 메뉴가 닫힌 뒤에는 정상적으로 인식이 실행된다.
    fireEvent.click(screen.getByRole("button", { name: "문제 인식하기" }));
    expect(recognizeOnly).toHaveBeenCalledTimes(1);
  });

  it("메뉴에서 '사진 보관함'을 실제 탭(신뢰된 click)으로 고르면 숨은 file input의 click이 취소·전파 차단 없이 1회 발생한다(P0 회귀, input.click 모킹 없음)", () => {
    renderWithMenuOpen();
    const fileInput = screen.getByTestId("photo-upload-input");
    const observed: Event[] = [];
    const onInputClick = (event: Event) => observed.push(event);
    const onDocumentBubble = vi.fn((event: Event) => {
      if (event.target === fileInput) {
        observed.push(event);
      }
    });
    fileInput.addEventListener("click", onInputClick);
    document.addEventListener("click", onDocumentBubble);

    dispatchTrustedClick(screen.getByRole("menuitem", { name: "사진 보관함" }));

    // [input 리스너, document 버블 리스너]가 같은 이벤트를 받았다 = 전파가 막히지 않았다.
    expect(observed).toHaveLength(2);
    const [atInput, atDocument] = observed;
    expect(atInput).toBe(atDocument);
    expect(atInput?.defaultPrevented).toBe(false);
    expect(atInput?.isTrusted).toBe(false);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.queryByText("CameraPage")).not.toBeInTheDocument();

    fileInput.removeEventListener("click", onInputClick);
    document.removeEventListener("click", onDocumentBubble);
  });

  it("메뉴가 열린 채 같은 토글의 '필기로 문제 인식'을 탭하면 메뉴가 닫히고 필기 모드가 바로 선택된다(오너 결정)", () => {
    renderWithMenuOpen();

    const notCanceled = dispatchTrustedClick(screen.getByRole("button", { name: "필기로 문제 인식" }));

    expect(notCanceled).toBe(true);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "필기로 문제 인식" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(getByExactText("문제를 펜으로 쓰면 인식 할 수 있습니다.  ")).toBeInTheDocument();
  });

  it("scrim이 ActionBar까지 덮도록 메뉴가 든 토글 래퍼(z-[1])와 ActionBar 래퍼가 같은 z-10 컨테이너 안에 있고, 이 컨테이너가 DOM상 마지막 z-10 오버레이다", () => {
    renderWithMenuOpen({
      capturedImage: { blob: new Blob(), previewUrl: "blob:test-preview" },
      hasProblemInput: true,
    });

    const toggleWrapper = screen
      .getByRole("button", { name: "사진으로 문제 인식" })
      .closest("[data-canvas-occluder]");
    const actionBarWrapper = screen
      .getByRole("button", { name: "문제 인식하기" })
      .closest("[data-canvas-occluder]");
    const flowContainer = toggleWrapper?.parentElement;
    expect(toggleWrapper).toContainElement(screen.getByTestId("action-menu-scrim"));
    expect(toggleWrapper).toHaveClass("relative", "z-[1]");
    expect(actionBarWrapper?.parentElement).toBe(flowContainer);
    expect(actionBarWrapper?.className).not.toMatch(/(^|\s)z-/);

    const zTenOverlays = Array.from(document.querySelectorAll("div.z-10"));
    expect(zTenOverlays[zTenOverlays.length - 1]).toBe(flowContainer);
  });
});

describe("SolvePencilcanvasPage — INPUT 단계 SolveScroll(WORK 단계와 동일한 실제 스크롤 가능 여부 기반, 오너 결정 2026-09)", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () => createMockContext() as unknown as CanvasRenderingContext2D,
    );
  });

  it("INPUT 단계 진입 직후(콘텐츠가 없어 스크롤이 불필요한 초기 상태)에는 SolveScroll이 disabled 상태다(마커 탭이 무효화된다)", () => {
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <ProblemInputContext.Provider value={createContextValue()}>
          <Routes>
            <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
          </Routes>
        </ProblemInputContext.Provider>
      </MemoryRouter>,
    );

    const marker = screen.getByLabelText("풀이 100% 지점으로 스크롤 이동");
    expect(marker).toHaveAttribute("aria-disabled", "true");
    expect(marker).toBeDisabled();
  });

  it("INPUT 캔버스가 마운트 시점부터 실제로 스크롤 가능하면(WORK 단계와 동일한 scrollable 코드 경로) SolveScroll의 disabled가 하드코딩된 true가 아니라 그 상태를 반영해 활성화된다", () => {
    // jsdom은 scrollHeight/clientHeight를 항상 0으로 보고하므로, `HandwritingCanvas`가 마운트
    // 시점에 직접 호출하는 `measureOuterHeight`/`resizeCanvasToContent`(`notifyScrollable` 트리거)가
    // "콘텐츠가 뷰포트보다 큼"을 관찰하도록 `Element.prototype` 접근자를 렌더 전에 미리 스텁한다
    // (`HandwritingCanvas.test.tsx`가 인스턴스에 직접 `Object.defineProperty`하는 것과 동일한
    // 취지이며, 렌더 전에 걸어야 마운트 시점 첫 호출에도 반영된다).
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(400);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(100);

    const { container } = render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <ProblemInputContext.Provider value={createContextValue()}>
          <Routes>
            <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
          </Routes>
        </ProblemInputContext.Provider>
      </MemoryRouter>,
    );

    // INPUT 캔버스가 `scrollable` prop을 받으면 `HandwritingCanvas`가 outer 뷰포트에
    // `overflow-y-auto` 클래스를 붙인다(`scrollable=false`였다면 이 클래스 자체가 없다) — WORK
    // 단계와 동일한 코드 경로를 타는지 확인하는 근거다.
    expect(container.querySelector(".overflow-y-auto")).not.toBeNull();

    const marker = screen.getByLabelText("풀이 100% 지점으로 스크롤 이동");
    expect(marker).toHaveAttribute("aria-disabled", "false");
    expect(marker).not.toBeDisabled();
  });
});

describe("SolvePencilcanvasPage — WORK 단계 402(subscription_required) 결제 유도 팝업 배선", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () => createMockContext() as unknown as CanvasRenderingContext2D,
    );
  });

  function renderWorkError(overrides: Partial<ProblemInputContextValue>) {
    const resetRecognizeWork = vi.fn();
    const resetDiagnose = vi.fn();
    const cancelRecognition = vi.fn();
    const resetSubmission = vi.fn();
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <ProblemInputContext.Provider
          value={createContextValue({
            hasProblemInput: true,
            problemId: "problem-1",
            recognizedText: "1+1=?",
            resetRecognizeWork,
            resetDiagnose,
            cancelRecognition,
            resetSubmission,
            ...overrides,
          })}
        >
          <Routes>
            <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
          </Routes>
        </ProblemInputContext.Provider>
      </MemoryRouter>,
    );
    return { resetRecognizeWork, resetDiagnose, cancelRecognition, resetSubmission };
  }

  it("풀이 인식(recognizeWork)이 402면 결제 유도 팝업만 뜨고 '풀이를 인식하지 못했습니다' 팝업은 뜨지 않으며, 닫기(X)는 WORK 오류 정리 함수를 부른다", async () => {
    const mocks = renderWorkError({
      recognizeWorkStatus: "error",
      recognizeWorkErrorKind: "subscription_required",
      recognizeWorkErrorMessage: "구독이 필요합니다.",
    });

    const dialog = await screen.findByRole("dialog", { name: "Basic 구독이 필요해요" });
    expect(dialog).toBeInTheDocument();
    expect(screen.queryByText("풀이를 인식하지 못했습니다")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "인식취소" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    expect(mocks.resetRecognizeWork).toHaveBeenCalledTimes(1);
    expect(mocks.resetDiagnose).toHaveBeenCalledTimes(1);
    expect(mocks.cancelRecognition).not.toHaveBeenCalled();
    expect(mocks.resetSubmission).not.toHaveBeenCalled();
  });

  it("진단(diagnose)이 402면 결제 유도 팝업만 뜨고 '진단하지 못했습니다' 팝업은 뜨지 않으며, 닫기(X)는 WORK 오류 정리 함수를 부른다", async () => {
    const mocks = renderWorkError({
      recognizeWorkStatus: "success",
      diagnoseStatus: "error",
      diagnoseErrorKind: "subscription_required",
      diagnoseErrorMessage: "구독이 필요합니다.",
    });

    const dialog = await screen.findByRole("dialog", { name: "Basic 구독이 필요해요" });
    expect(dialog).toBeInTheDocument();
    expect(screen.queryByText("진단하지 못했습니다")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "인식취소" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    expect(mocks.resetRecognizeWork).toHaveBeenCalledTimes(1);
    expect(mocks.resetDiagnose).toHaveBeenCalledTimes(1);
    expect(mocks.cancelRecognition).not.toHaveBeenCalled();
    expect(mocks.resetSubmission).not.toHaveBeenCalled();
  });

  it("대조군: 진단 실패가 402가 아니면(errorKind null) 기존 '진단하지 못했습니다' 팝업이 뜨고 결제 유도 팝업은 뜨지 않는다", () => {
    renderWorkError({ recognizeWorkStatus: "success", diagnoseStatus: "error", diagnoseErrorKind: null });

    expect(screen.getByText("진단하지 못했습니다")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Basic 구독이 필요해요" })).not.toBeInTheDocument();
  });
});
