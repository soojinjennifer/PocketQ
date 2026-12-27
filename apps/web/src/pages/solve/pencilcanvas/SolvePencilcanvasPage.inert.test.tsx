import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import type { CheckoutPreviewResponse } from "shared-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ProblemInputContext,
  type ProblemInputContextValue,
} from "../../../features/problem-input/ProblemInputContext";
import type { PreparePhotoResult } from "../../../features/problem-input/preparePhotoForUpload";
import { SUBSCRIPTION_PREVIEW_WAIT_MS } from "../../../features/billing/SubscriptionRequiredModal";
import { expectBackgroundInert, expectNoInert } from "../../../test/expectBackgroundInert";
import { createProblemInputContextValue as createContextValue } from "../../../test/problemInputContextValue";
import { SolvePencilcanvasPage } from "./SolvePencilcanvasPage";

// N-5: 풀이 화면(pencilcanvas) 모달 P1~P6이 열린 동안 배경(헤더·캔버스·PenRail·ActionBar)이 `inert`인지 구조로 검증한다.

const { mockPreparePhoto, mockFetchPreview } = vi.hoisted(() => ({
  mockPreparePhoto: vi.fn<(file: File) => Promise<PreparePhotoResult>>(),
  mockFetchPreview: vi.fn<() => Promise<CheckoutPreviewResponse>>(),
}));
vi.mock("../../../features/problem-input/preparePhotoForUpload", () => ({
  preparePhotoForUpload: (file: File) => mockPreparePhoto(file),
}));
// 402 결제 유도 팝업은 크레딧 미리보기도 함께 부른다(BILL-12A·12D) — 크레딧 스위치 꺼짐으로 즉시 응답해 기존 BILL-2 형태를 유지한다.
vi.mock("../../../shared/api/billingCredits", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../shared/api/billingCredits")>()),
  fetchCreditCheckoutPreview: () => Promise.resolve({ available: false }),
}));
vi.mock("../../../shared/api/billingCheckout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../shared/api/billingCheckout")>()),
  fetchCheckoutPreview: () => mockFetchPreview(),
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

function createMockContext() {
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

function page(overrides: Partial<ProblemInputContextValue>) {
  return (
    <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
      <ProblemInputContext.Provider value={createContextValue(overrides)}>
        <Routes>
          <Route path="/solve/pencilcanvas" element={<SolvePencilcanvasPage />} />
        </Routes>
      </ProblemInputContext.Provider>
    </MemoryRouter>
  );
}

const WORK: Partial<ProblemInputContextValue> = {
  hasProblemInput: true,
  problemId: "problem-1",
  recognizedText: "1+1=?",
};

beforeEach(() => {
  mockPreparePhoto.mockReset();
  mockFetchPreview.mockReset();
  mockFetchPreview.mockResolvedValue({ available: false });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () => createMockContext() as unknown as CanvasRenderingContext2D,
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("SolvePencilcanvasPage — 모달 열림 시 배경 inert(N-5)", () => {
  it("모달이 없으면 inert가 없다", () => {
    render(page({}));
    expectNoInert();
  });

  it("P1 인식 미리보기 팝업: 열리면 배경 inert, '계속하기'로 닫으면 해제", async () => {
    render(
      page({
        hasProblemInput: true,
        capturedImage: { blob: new Blob(), previewUrl: "blob:test-preview" },
        recognizeOnly: () => Promise.resolve("problem-1"),
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "문제 인식하기" }));
    await screen.findByRole("dialog", { name: "문제가 인식 되었습니다" });
    expectBackgroundInert();

    fireEvent.click(screen.getByRole("button", { name: "계속하기" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expectNoInert();
  });

  it("P2 사진 업로드 오류: 열리면 배경 inert, '확인'으로 닫으면 해제", async () => {
    mockPreparePhoto.mockResolvedValue({ ok: false, kind: "not-image" });
    render(page({}));
    const input = screen.getByTestId("photo-upload-input");
    Object.defineProperty(input, "files", { value: [new File(["x"], "a.txt")], configurable: true });
    fireEvent.change(input);

    await screen.findByRole("alertdialog", { name: "사진을 올리지 못했습니다" });
    expectBackgroundInert();

    fireEvent.click(screen.getByRole("button", { name: "확인" }));
    expectNoInert();
  });

  it("P3 인식 402 결제 유도 팝업: 열리면 배경 inert, 오류가 정리되면 해제", async () => {
    const { rerender } = render(page({ recognizeStatus: "error", recognizeErrorKind: "subscription_required" }));
    await screen.findByRole("dialog", { name: "Basic 구독이 필요해요" });
    expectBackgroundInert();

    rerender(page({}));
    expect(screen.queryByRole("dialog")).toBeNull();
    expectNoInert();
  });

  it("P3 미리보기를 기다리는 동안(최대 3초, 아무것도 그리지 않음)은 inert가 없고, 팝업이 뜨면 inert", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    mockFetchPreview.mockReturnValue(new Promise<CheckoutPreviewResponse>(() => undefined));
    render(page({ recognizeStatus: "error", recognizeErrorKind: "subscription_required" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expectNoInert();
    expect(screen.getByRole("button", { name: "문제 인식하기" })).not.toHaveAttribute("inert");

    act(() => {
      vi.advanceTimersByTime(SUBSCRIPTION_PREVIEW_WAIT_MS);
    });
    expect(screen.getByRole("dialog", { name: "Basic 구독이 필요해요" })).toBeInTheDocument();
    expectBackgroundInert();
  });

  it("P4 인식 실패: 열리면 배경 inert(캔버스 재마운트 없음), 닫히면 해제", () => {
    const { rerender } = render(page({}));
    const canvas = document.querySelector("canvas");
    expect(canvas).not.toBeNull();

    rerender(page({ recognizeStatus: "error" }));
    expect(screen.getByRole("alertdialog", { name: "문제를 인식하지 못했습니다" })).toBeInTheDocument();
    expectBackgroundInert();
    expect(document.querySelector("canvas")).toBe(canvas);

    rerender(page({}));
    expectNoInert();
    expect(document.querySelector("canvas")).toBe(canvas);
  });

  it("P5 WORK 단계 402 결제 유도 팝업: 열리면 배경 inert, 닫히면 해제", async () => {
    const { rerender } = render(
      page({ ...WORK, recognizeWorkStatus: "error", recognizeWorkErrorKind: "subscription_required" }),
    );
    await screen.findByRole("dialog", { name: "Basic 구독이 필요해요" });
    expectBackgroundInert();

    rerender(page(WORK));
    expectNoInert();
  });

  it("P6 WORK 단계 진단 실패: 열리면 배경 inert(WORK 캔버스 재마운트 없음), 닫히면 해제", () => {
    const { rerender } = render(page(WORK));
    const canvas = document.querySelector("canvas");

    rerender(page({ ...WORK, recognizeWorkStatus: "success", diagnoseStatus: "error" }));
    expect(screen.getByRole("alertdialog", { name: "진단하지 못했습니다" })).toBeInTheDocument();
    expectBackgroundInert();
    expect(document.querySelector("canvas")).toBe(canvas);

    rerender(page(WORK));
    expectNoInert();
  });

  it("P7 로고 확인 팝업: 작업 중 로고를 누르면 배경만 inert(팝업은 inert 밖), '계속 풀기'로 닫으면 해제", () => {
    render(page(WORK));
    fireEvent.click(screen.getByRole("link", { name: "수풀잉 홈" }));
    expect(screen.getByRole("alertdialog", { name: "홈으로 갈까요?" })).toBeInTheDocument();
    expectBackgroundInert();

    fireEvent.click(screen.getByRole("button", { name: "계속 풀기" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expectNoInert();
  });
});
