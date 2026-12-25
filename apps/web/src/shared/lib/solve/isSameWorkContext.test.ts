import { describe, expect, it } from "vitest";
import { isSameWorkContext } from "./isSameWorkContext";

const BASE = { lines: [{ lineNo: 1, latex: "x" }, { lineNo: 2, latex: "y" }], lastValidLine: 1, stallLine: 2 };

describe("isSameWorkContext", () => {
  it("줄과 판정이 같으면 true", () => {
    expect(isSameWorkContext(BASE, structuredClone(BASE))).toBe(true);
  });

  it.each([
    ["줄 내용", { ...BASE, lines: [{ lineNo: 1, latex: "x" }, { lineNo: 2, latex: "z" }] }],
    ["줄 번호", { ...BASE, lines: [{ lineNo: 1, latex: "x" }, { lineNo: 3, latex: "y" }] }],
    ["줄 수", { ...BASE, lines: [{ lineNo: 1, latex: "x" }] }],
    ["마지막 확인 줄", { ...BASE, lastValidLine: 0 }],
    ["막힌 줄", { ...BASE, stallLine: null }],
  ])("%s이 다르면 false", (_name, other) => {
    expect(isSameWorkContext(BASE, other)).toBe(false);
    expect(isSameWorkContext(other, BASE)).toBe(false);
  });
});
