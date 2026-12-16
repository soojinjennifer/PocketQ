import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { ProblemInputContext, type ProblemInputContextValue } from "./ProblemInputContext";
import { useHasSolveWorkInProgress } from "./useHasSolveWorkInProgress";

type WorkFields = Pick<ProblemInputContextValue, "hasProblemInput" | "problemId" | "workStrokes">;

function renderWith(fields: WorkFields) {
  // 훅이 읽는 세 필드만 채운 최소 컨텍스트(RequireProblemInputGuard.test와 같은 방식).
  const value = fields as ProblemInputContextValue;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ProblemInputContext.Provider value={value}>{children}</ProblemInputContext.Provider>
  );
  return renderHook(() => useHasSolveWorkInProgress(), { wrapper }).result.current;
}

const EMPTY: WorkFields = { hasProblemInput: false, problemId: null, workStrokes: [] };

describe("useHasSolveWorkInProgress", () => {
  it("입력도 세션도 없으면 false", () => {
    expect(renderWith(EMPTY)).toBe(false);
  });

  it("사진 또는 문제 필기가 있으면 true", () => {
    expect(renderWith({ ...EMPTY, hasProblemInput: true })).toBe(true);
  });

  it("문제 인식이 끝나 풀이 세션이 시작됐으면 true", () => {
    expect(renderWith({ ...EMPTY, problemId: "p-1" })).toBe(true);
  });

  it("풀이 캔버스에 필기가 있으면 true", () => {
    const workStrokes = [{}] as unknown as ProblemInputContextValue["workStrokes"];
    expect(renderWith({ ...EMPTY, workStrokes })).toBe(true);
  });
});
