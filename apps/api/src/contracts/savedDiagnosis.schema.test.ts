import { describe, expect, it } from "vitest";
import { problemHistoryDetailSchema, problemHistoryListResponseSchema, savedDiagnosisSchema } from "validation";

const diagnosis = {
  lines: [
    { lineNo: 1, latex: "x^2-5x+6=0" },
    { lineNo: 2, latex: "x=-2" },
  ],
  lastValidLine: 1,
  stallLine: 2,
  errorTypeLabel: "부호 실수",
  errorDetail: "부호를 다시 확인해 보세요.",
  relatedConcepts: ["인수분해"],
  reachedAnswerWithNotes: false,
  isLowConfidence: false,
};
const item = { problemId: "p", recognizedText: "t", conceptTags: [], createdAt: "2026-12-22" };
const detail = { problemId: "p", recognizedText: "t", recognizedLatex: null, createdAt: "2026-12-22", solution: null, chatMessages: [] };

describe("오답노트 응답 스키마(MYPAGE-7·8)", () => {
  it("진단 키가 없는 기존 응답은 그대로 통과하고 키가 새로 생기지 않는다", () => {
    expect(JSON.stringify(problemHistoryListResponseSchema.parse({ items: [item] }))).toBe(JSON.stringify({ items: [item] }));
    expect(problemHistoryDetailSchema.parse(detail)).not.toHaveProperty("diagnosis");
  });

  it("진단이 있으면 목록 요약과 상세를 그대로 돌려준다", () => {
    const summary = { stallLine: 2, reachedAnswerWithNotes: false, isLowConfidence: false };
    const list = { items: [{ ...item, diagnosis: summary }], wrongNoteAvailable: true };
    expect(problemHistoryListResponseSchema.parse(list)).toEqual(list);
    expect(problemHistoryDetailSchema.parse({ ...detail, diagnosis }).diagnosis).toEqual(diagnosis);
  });

  it.each([
    ["빈 풀이 줄", { lines: [] }],
    ["줄 번호 중복", { lines: [{ lineNo: 1, latex: "a" }, { lineNo: 1, latex: "b" }] }],
    ["막힌 줄 0", { stallLine: 0 }],
    ["진단 값 누락", { errorDetail: undefined }],
  ])("%s은 거부한다", (_name, patch) => {
    expect(savedDiagnosisSchema.safeParse({ ...diagnosis, ...patch }).success).toBe(false);
  });
});
