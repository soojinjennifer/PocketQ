import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import type { Diagnosis, Solution } from "shared-types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ProblemInputContext,
  type ProblemInputContextValue,
} from "../../../features/problem-input/ProblemInputContext";
import { createProblemInputContextValue } from "../../../test/problemInputContextValue";
import { SolveLandscapePage } from "./SolveLandscapePage";

// 402 결제 유도 팝업은 크레딧 미리보기도 함께 부른다(BILL-12A·12D) — 크레딧 스위치 꺼짐으로 즉시 응답해 기존 BILL-2 형태를 유지한다.
vi.mock("../../../shared/api/billingCredits", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../shared/api/billingCredits")>()),
  fetchCreditCheckoutPreview: () => Promise.resolve({ available: false }),
}));
// 402 결제 유도 팝업(`SubscriptionRequiredModal`)이 부르는 결제 미리보기 — 결제 닫힘으로 즉시 응답해 3초 대기 없이
// CTA 없는 닫힘 형태로 곧바로 뜨게 한다.
vi.mock("../../../shared/api/billingCheckout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../shared/api/billingCheckout")>()),
  fetchCheckoutPreview: () => Promise.resolve({ available: false }),
}));

const SUBSCRIPTION_DIALOG = { name: "Basic 구독이 필요해요" } as const;
const CHAT_INLINE_ERROR = "후속 질문 서버 오류 문구";

const DIAGNOSIS: Diagnosis = {
  lastValidLine: 1,
  stallLine: 2,
  errorTypeLabel: "부호 오류",
  errorDetail: "부호를 반대로 옮겼습니다.",
  relatedConcepts: ["일차방정식"],
  reachedAnswerWithNotes: false,
  isLowConfidence: false,
  conceptExplanations: [],
  identifiedMethod: null,
  isMethodApplicable: true,
  methodApplicabilityNote: null,
  problemAnswerLatex: "2",
};

const SOLUTION: Solution = {
  conceptMd: "개념 설명",
  solutionMd: "풀이 설명",
  answerMd: "2",
  conceptTags: ["일차방정식"],
  aiProvider: "openai",
  aiModel: "test-model",
};

/** 진단(DIAG) 결과가 준비된 RESULT 단계 — 이어풀기·후속 질문이 일어나는 상태. */
const DIAGNOSIS_READY: Partial<ProblemInputContextValue> = {
  hasProblemInput: true,
  problemId: "problem-1",
  recognizedText: "x+1=3",
  recognizeStatus: "success",
  recognizeWorkStatus: "success",
  workLines: [],
  diagnoseStatus: "success",
  diagnosis: DIAGNOSIS,
};

/** WORK-4(풀이 보기) 결과가 준비된 RESULT 단계 — `ResultPanel`의 `chatFooter` 슬롯 경로. */
const SOLVE_READY: Partial<ProblemInputContextValue> = {
  hasProblemInput: true,
  problemId: "problem-1",
  recognizedText: "x+1=3",
  recognizeStatus: "success",
  solveStatus: "success",
  solveResult: SOLUTION,
};

function createMockContext(): Partial<CanvasRenderingContext2D> {
  return {
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    translate: vi.fn(),
    drawImage: vi.fn(),
    fill: vi.fn(),
  };
}

function renderPage(overrides: Partial<ProblemInputContextValue>) {
  const mocks = {
    resetResume: vi.fn(),
    dismissChatError: vi.fn(),
    resetChat: vi.fn(),
    resetSubmission: vi.fn(),
    resetRecognizeWork: vi.fn(),
    resetDiagnose: vi.fn(),
  };
  render(
    <MemoryRouter initialEntries={["/solve/landscape"]}>
      <ProblemInputContext.Provider value={createProblemInputContextValue({ ...mocks, ...overrides })}>
        <Routes>
          <Route path="/solve/landscape" element={<SolveLandscapePage />} />
        </Routes>
      </ProblemInputContext.Provider>
    </MemoryRouter>,
  );
  return mocks;
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () => createMockContext() as CanvasRenderingContext2D,
  );
  // 채팅 스크롤 앵커(`scrollIntoView`)는 jsdom에 없다.
  Element.prototype.scrollIntoView = vi.fn();
});

describe("SolveLandscapePage — 이어풀기(resume) 402(subscription_required) 결제 유도 팝업 배선", () => {
  it("이어풀기가 402면 결제 유도 팝업만 뜨고 '이어풀기를 만들지 못했습니다' 팝업은 뜨지 않으며, 닫기(X)는 resetResume을 부른다", async () => {
    const mocks = renderPage({
      ...DIAGNOSIS_READY,
      resumeMode: "own",
      resumeStatus: "error",
      resumeErrorKind: "subscription_required",
      resumeErrorMessage: "구독이 필요합니다.",
    });

    expect(await screen.findByRole("dialog", SUBSCRIPTION_DIALOG)).toBeInTheDocument();
    expect(screen.queryByText("이어풀기를 만들지 못했습니다")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    expect(mocks.resetResume).toHaveBeenCalledTimes(1);
    expect(mocks.dismissChatError).not.toHaveBeenCalled();
    expect(mocks.resetSubmission).not.toHaveBeenCalled();
  });

  it("대조군: 이어풀기 실패가 402가 아니면 기존 '이어풀기를 만들지 못했습니다' 팝업이 뜨고 결제 유도 팝업은 뜨지 않는다", () => {
    renderPage({
      ...DIAGNOSIS_READY,
      resumeMode: "own",
      resumeStatus: "error",
      resumeErrorKind: null,
      resumeErrorMessage: null,
    });

    expect(screen.getByText("이어풀기를 만들지 못했습니다")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", SUBSCRIPTION_DIALOG)).not.toBeInTheDocument();
  });
});

describe("SolveLandscapePage — 후속 질문(chat) 402(subscription_required) 결제 유도 팝업 배선", () => {
  it.each([
    ["진단 결과(DIAG) ChatFooter", DIAGNOSIS_READY],
    ["풀이 결과(ResultPanel) ChatFooter", SOLVE_READY],
  ])(
    "%s: 후속 질문이 402면 결제 유도 팝업만 뜨고 인라인 오류는 숨겨지며, 닫기(X)는 dismissChatError만 부른다(resetChat 미호출)",
    async (_label, ready) => {
      const mocks = renderPage({
        ...ready,
        chatStatus: "error",
        chatErrorKind: "subscription_required",
        chatErrorMessage: CHAT_INLINE_ERROR,
      });

      expect(await screen.findByRole("dialog", SUBSCRIPTION_DIALOG)).toBeInTheDocument();
      expect(screen.queryByText(CHAT_INLINE_ERROR)).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "닫기" }));
      expect(mocks.dismissChatError).toHaveBeenCalledTimes(1);
      expect(mocks.resetChat).not.toHaveBeenCalled();
      expect(mocks.resetResume).not.toHaveBeenCalled();
      expect(mocks.resetSubmission).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["진단 결과(DIAG) ChatFooter", DIAGNOSIS_READY],
    ["풀이 결과(ResultPanel) ChatFooter", SOLVE_READY],
  ])("대조군 %s: 후속 질문 실패가 402가 아니면 인라인 오류가 보이고 결제 유도 팝업은 뜨지 않는다", (_label, ready) => {
    renderPage({ ...ready, chatStatus: "error", chatErrorKind: null, chatErrorMessage: CHAT_INLINE_ERROR });

    expect(screen.getByText(CHAT_INLINE_ERROR)).toBeInTheDocument();
    expect(screen.queryByRole("dialog", SUBSCRIPTION_DIALOG)).not.toBeInTheDocument();
  });
});
