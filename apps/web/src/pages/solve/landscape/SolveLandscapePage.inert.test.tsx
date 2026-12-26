import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import type { Diagnosis } from "shared-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ProblemInputContext,
  type ProblemInputContextValue,
} from "../../../features/problem-input/ProblemInputContext";
import { expectBackgroundInert, expectNoInert } from "../../../test/expectBackgroundInert";
import { createProblemInputContextValue } from "../../../test/problemInputContextValue";
import { SolveLandscapePage } from "./SolveLandscapePage";

// N-5: 결과 화면(landscape) 모달 L1~L5가 열린 동안 배경(헤더·캔버스·결과 패널·ActionBar)이 `inert`인지 구조로 검증한다.

// 402 결제 유도 팝업은 크레딧 미리보기도 함께 부른다(BILL-12A·12D) — 크레딧 스위치 꺼짐으로 즉시 응답해 기존 BILL-2 형태를 유지한다.
vi.mock("../../../shared/api/billingCredits", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../shared/api/billingCredits")>()),
  fetchCreditCheckoutPreview: () => Promise.resolve({ available: false }),
}));
vi.mock("../../../shared/api/billingCheckout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../shared/api/billingCheckout")>()),
  fetchCheckoutPreview: () => Promise.resolve({ available: false }),
}));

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

function page(overrides: Partial<ProblemInputContextValue>) {
  return (
    <MemoryRouter initialEntries={["/solve/landscape"]}>
      <ProblemInputContext.Provider value={createProblemInputContextValue(overrides)}>
        <Routes>
          <Route path="/solve/landscape" element={<SolveLandscapePage />} />
          <Route path="/solve/pencilcanvas" element={<div>Pencilcanvas</div>} />
        </Routes>
      </ProblemInputContext.Provider>
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () =>
      ({
        setTransform: vi.fn(),
        clearRect: vi.fn(),
        fillRect: vi.fn(),
        translate: vi.fn(),
        drawImage: vi.fn(),
        fill: vi.fn(),
      }) as unknown as CanvasRenderingContext2D,
  );
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("SolveLandscapePage — 모달 열림 시 배경 inert(N-5)", () => {
  it("모달이 없으면 inert가 없다", () => {
    render(page(DIAGNOSIS_READY));
    expectNoInert();
  });

  it("L1 결제 유도 팝업(이어풀기 402): 열리면 배경 inert, 오류가 정리되면 해제(캔버스 재마운트 없음)", async () => {
    const { rerender } = render(page(DIAGNOSIS_READY));
    const canvas = document.querySelector("canvas");
    expect(canvas).not.toBeNull();

    rerender(
      page({ ...DIAGNOSIS_READY, resumeMode: "own", resumeStatus: "error", resumeErrorKind: "subscription_required" }),
    );
    await screen.findByRole("dialog", { name: "Basic 구독이 필요해요" });
    expectBackgroundInert();
    expect(document.querySelector("canvas")).toBe(canvas);

    rerender(page(DIAGNOSIS_READY));
    expectNoInert();
    expect(document.querySelector("canvas")).toBe(canvas);
  });

  it("L2 풀이 생성 실패: 열리면 배경 inert, 닫히면 해제", () => {
    const { rerender } = render(page({ hasProblemInput: true, recognizeStatus: "success", solveStatus: "error" }));
    expect(screen.getByRole("alertdialog", { name: "풀이를 만들지 못했습니다" })).toBeInTheDocument();
    expectBackgroundInert();

    rerender(page({ hasProblemInput: true, recognizeStatus: "success" }));
    expectNoInert();
  });

  it("L3 이어풀기 실패: 열리면 배경 inert, 닫히면 해제", () => {
    const { rerender } = render(page({ ...DIAGNOSIS_READY, resumeMode: "own", resumeStatus: "error" }));
    expect(screen.getByRole("alertdialog", { name: "이어풀기를 만들지 못했습니다" })).toBeInTheDocument();
    expectBackgroundInert();

    rerender(page(DIAGNOSIS_READY));
    expectNoInert();
  });

  it("L4 이어풀기 검증 실패: 열리면 배경 inert, 닫히면 해제", () => {
    const { rerender } = render(
      page({
        ...DIAGNOSIS_READY,
        resumeMode: "own",
        resumeStatus: "success",
        resumeSolution: { mode: "own", methodName: "2번째 줄부터 이어가기", solutionMd: "풀이", answerMd: "2", verified: false },
      }),
    );
    expect(screen.getByRole("alertdialog", { name: "이어풀기 검증에 실패했습니다" })).toBeInTheDocument();
    expectBackgroundInert();

    rerender(page(DIAGNOSIS_READY));
    expectNoInert();
  });

  it("L5 재입력 확인 팝업: '수정'으로 열리면 배경 inert", () => {
    render(page(DIAGNOSIS_READY));
    const [editButton] = screen.getAllByRole("button", { name: /수정/ });
    if (!editButton) throw new Error("수정 버튼");
    fireEvent.click(editButton);
    expect(screen.getByRole("dialog", { name: "문제를 다시 입력해주세요" })).toBeInTheDocument();
    expectBackgroundInert();

    fireEvent.click(screen.getByRole("button", { name: "확인" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("L6 로고 확인 팝업: 작업 중 로고를 누르면 배경만 inert(팝업은 inert 밖), '계속 풀기'로 닫으면 해제", () => {
    render(page(DIAGNOSIS_READY));
    fireEvent.click(screen.getByRole("link", { name: "수풀잉 홈" }));
    expect(screen.getByRole("alertdialog", { name: "홈으로 갈까요?" })).toBeInTheDocument();
    expectBackgroundInert();

    fireEvent.click(screen.getByRole("button", { name: "계속 풀기" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expectNoInert();
  });
});
