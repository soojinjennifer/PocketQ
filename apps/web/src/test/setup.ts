import "@testing-library/jest-dom";
import { vi } from "vitest";

// jsdom은 URL.createObjectURL/revokeObjectURL을 구현하지 않는다(카메라 촬영 미리보기 테스트용 최소 폴리필).
if (typeof URL.createObjectURL !== "function") {
  let objectUrlCounter = 0;
  URL.createObjectURL = () => `blob:mock-${(objectUrlCounter += 1)}`;
}
if (typeof URL.revokeObjectURL !== "function") {
  URL.revokeObjectURL = () => {};
}

// jsdom은 ResizeObserver를 구현하지 않는다(필기 캔버스 `HandwritingCanvas` 테스트용 최소 폴리필).
if (typeof globalThis.ResizeObserver !== "function") {
  class ResizeObserverPolyfill {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  globalThis.ResizeObserver = ResizeObserverPolyfill;
}

// jsdom은 Path2D를 구현하지 않는다(`strokeToPath`가 생성하는 Path2D용 최소 폴리필 —
// 실제 경로 지오메트리는 필요 없고 `new Path2D(...)`/`.arc(...)` 호출이 에러 없이 동작하기만 하면 된다).
if (typeof globalThis.Path2D !== "function") {
  class Path2DPolyfill {
    constructor(_path?: string) {
      void _path;
    }
    arc(): void {}
  }
  globalThis.Path2D = Path2DPolyfill as unknown as typeof Path2D;
}

// NOTICE-1 약관 개정 고지는 실제 시계(12/22 18:00 KST 이후)에 따라 Solve·마이페이지에 팝업을 띄운다. 기존 화면 테스트가
// 날짜에 따라 깨지지 않도록 모든 테스트에서 고지 목록을 비운다. 고지를 검증하는 테스트는 `vi.unmock`으로 되돌리고
// 가짜 시계(`vi.useFakeTimers({ toFake: ["Date"] })`)로 시각을 고정한다.
vi.mock("../features/notice/legalNotices", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../features/notice/legalNotices")>()),
  LEGAL_NOTICES: [],
}));
