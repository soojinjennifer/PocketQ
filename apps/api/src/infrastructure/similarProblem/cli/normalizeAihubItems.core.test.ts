import { describe, expect, it } from "vitest";
import { QUALITY_FLAGS } from "../normalizedItemSchema";
import { applyLimit, normalizeAihubItems, type LabelFileInput } from "./normalizeAihubItems.core";

/** 합성 라벨 빌더(테스트 전용, 실제 AI Hub 텍스트 미사용). */
function buildSyntheticLabel(
  overrides: { itemId?: string; answer?: string | null; answerClass?: string; difficulty?: string; problemType?: string; s2022?: string[] } = {},
): unknown {
  const learning: unknown[] = [
    { class_num: 1, class_name: "문항(텍스트)", class_info_list: [{ Type: "bbox", Type_value: [], text_description: `합성 문항 ${overrides.itemId ?? "기본"}: $x+1=3$일 때 $x$의 값을 구하시오.` }] },
    { class_num: 1, class_name: "해설(텍스트)", class_info_list: [{ Type: "bbox", Type_value: [], text_description: "합성 해설 본문: $x=2$" }] },
  ];
  if (overrides.answer !== null) {
    learning.push({
      class_num: 2,
      class_name: overrides.answerClass ?? "정답(텍스트)",
      class_info_list: [{ Type: "bbox", Type_value: [], text_description: overrides.answer ?? "$2$" }],
    });
  }
  return {
    raw_data_info: { publisher: "합성출판사", school: "고등학교", grade: "1학년", semester: "1학기", subject: "수학", revision_year: "2015" },
    source_data_info: {
      source_data_name: overrides.itemId ?? "SYN_TEST_000001",
      "2009_achievement_standard": [" "],
      "2015_achievement_standard": ["[10수학01-01] 합성 성취기준"],
      "2022_achievement_standard": overrides.s2022 ?? ["[10공수1-01-01] 합성 성취기준"],
      level_of_difficulty: overrides.difficulty ?? "중",
      types_of_problems: overrides.problemType ?? "주관식",
    },
    learning_data_info: learning,
  };
}

function file(relativePath: string, label: unknown): LabelFileInput {
  return { relativePath, rawText: JSON.stringify(label) };
}

const BASE_INPUTS: LabelFileInput[] = [
  file("SYN_TEST_000003.json", buildSyntheticLabel({ itemId: "SYN_TEST_000003", answer: null, difficulty: "상" })),
  file("SYN_TEST_000001.json", buildSyntheticLabel({ itemId: "SYN_TEST_000001" })),
  file("sub/SYN_TEST_000002.json", buildSyntheticLabel({ itemId: "SYN_TEST_000002", answerClass: "정답(이미지)", problemType: "객관식", s2022: [" "] })),
  { relativePath: "broken.json", rawText: '{"source_data_info": {"source_data_name": "SYN_TEST_000009", "합성 비밀' },
  { relativePath: "invalid.json", rawText: JSON.stringify({ source_data_info: {}, learning_data_info: [] }) },
  { relativePath: "bom.json", rawText: `﻿${JSON.stringify(buildSyntheticLabel({ itemId: "bom" }))}` },
];

describe("normalizeAihubItems", () => {
  it("파일별 실패를 이름과 사유로 기록하고 나머지는 계속 처리한다(BOM 파일은 성공)", () => {
    const result = normalizeAihubItems(BASE_INPUTS);
    expect(result.failures).toEqual([
      { file: "broken.json", reason: "INVALID_JSON" },
      { file: "invalid.json", reason: "SCHEMA_INVALID: source_data_info.source_data_name (invalid_type)" },
    ]);
    expect(result.records.map((record) => record.itemId)).toEqual(["SYN_TEST_000001", "SYN_TEST_000002", "SYN_TEST_000003", "bom"]);
  });

  it("입력 순서를 섞어도 JSONL/리포트가 바이트 단위로 같다", () => {
    const a = normalizeAihubItems(BASE_INPUTS);
    const b = normalizeAihubItems([...BASE_INPUTS].reverse());
    const c = normalizeAihubItems([BASE_INPUTS[3]!, BASE_INPUTS[0]!, BASE_INPUTS[5]!, BASE_INPUTS[1]!, BASE_INPUTS[4]!, BASE_INPUTS[2]!]);
    expect(b.jsonl).toBe(a.jsonl);
    expect(c.jsonl).toBe(a.jsonl);
    expect(b.reportJson).toBe(a.reportJson);
  });

  it("JSONL은 레코드마다 한 줄, 마지막 줄 뒤에도 개행", () => {
    const { jsonl, records } = normalizeAihubItems(BASE_INPUTS);
    expect(jsonl.endsWith("\n")).toBe(true);
    expect(jsonl.split("\n")).toHaveLength(records.length + 1);
    expect(JSON.parse(jsonl.split("\n")[0]!)).toEqual(records[0]);
  });

  it("itemId(코드 유닛 순) → sourceFile 순으로 정렬한다", () => {
    const result = normalizeAihubItems([
      file("z.json", buildSyntheticLabel({ itemId: "B" })),
      file("b.json", buildSyntheticLabel({ itemId: "a" })),
      file("a.json", buildSyntheticLabel({ itemId: "a" })),
    ]);
    expect(result.records.map((record) => `${record.itemId}|${record.sourceFile}`)).toEqual(["B|z.json", "a|a.json", "a|b.json"]);
  });

  it("중복 itemId는 모두 남기고 모두에 DUPLICATE_ITEM_ID", () => {
    const result = normalizeAihubItems([
      file("SYN_TEST_000001.json", buildSyntheticLabel()),
      file("copy/SYN_TEST_000001.json", buildSyntheticLabel()),
    ]);
    expect(result.records).toHaveLength(2);
    for (const record of result.records) {
      expect(record.qualityFlags).toEqual(["DUPLICATE_ITEM_ID"]);
    }
    expect(result.report.duplicateItemIds).toEqual(["SYN_TEST_000001"]);
  });

  it("파일명(NFC, 확장자 제외)과 itemId가 다르면 ITEM_ID_FILENAME_MISMATCH", () => {
    const result = normalizeAihubItems([
      file("다른이름.json", buildSyntheticLabel({ itemId: "SYN_TEST_000001" })),
      file("합성_문항.JSON", buildSyntheticLabel({ itemId: "합성_문항".normalize("NFD") })),
    ]);
    const byFile = new Map(result.records.map((record) => [record.sourceFile, record.qualityFlags]));
    expect(byFile.get("다른이름.json")).toEqual(["ITEM_ID_FILENAME_MISMATCH"]);
    expect(byFile.get("합성_문항.JSON")).toEqual([]);
  });

  it("리포트 수치가 정확하다", () => {
    const { report } = normalizeAihubItems(BASE_INPUTS, { skippedSymlinks: 2, readFailures: ["unreadable.json"] });
    expect(report.totals).toEqual({ files: 7, normalized: 4, failed: 3, skippedSymlinks: 2 });
    expect(report.failures.map((failure) => failure.file)).toEqual(["broken.json", "invalid.json", "unreadable.json"]);
    expect(report.failures[2]).toEqual({ file: "unreadable.json", reason: "READ_ERROR" });
    expect(Object.keys(report.qualityFlagCounts)).toEqual([...QUALITY_FLAGS]);
    expect(report.qualityFlagCounts.MISSING_ANSWER).toBe(1);
    expect(report.qualityFlagCounts.NO_2022_STANDARD).toBe(1);
    expect(report.qualityFlagCounts.CHOICES_REFERENCED_BUT_ABSENT).toBe(1);
    expect(report.qualityFlagCounts.ITEM_ID_FILENAME_MISMATCH).toBe(0);
    expect(report.qualityFlagCounts.PLACEHOLDER_IN_TEXT).toBe(0);
    expect(report.missingAnswerRate).toBe("0.2500");
    expect(report.standards).toEqual({ with2015: 4, with2022: 3, withNonBlank2009: 0 });
    expect(report.distributions.schoolGrade).toEqual({ "고등학교 1학년": 4 });
    expect(report.distributions.difficulty).toEqual({ 상: 1, 중: 3, 하: 0 });
    expect(report.distributions.problemType).toEqual({ 객관식: 1, 주관식: 3 });
    expect(report.distributions.answerContentSource).toEqual({ NONE: 1, TEXT: 2, IMAGE: 1, MIXED: 0 });
    expect(report.distributions.solutionContentSource).toEqual({ NONE: 0, TEXT: 4, IMAGE: 0, MIXED: 0 });
    expect(report.distributions.classNumDistinctCount).toEqual({ "1": 1, "2": 3 });
    expect(report.unknownClassNames).toEqual({});
    expect(report.duplicateItemIds).toEqual([]);
  });

  it("빈 입력이면 missingAnswerRate는 null", () => {
    expect(normalizeAihubItems([]).report.missingAnswerRate).toBeNull();
  });

  it("리포트에는 문항 텍스트가 절대 들어가지 않는다", () => {
    const { reportJson } = normalizeAihubItems(BASE_INPUTS);
    for (const fragment of ["합성 문항", "합성 해설", "$x", "합성 성취기준", "합성 비밀", "합성출판사"]) {
      expect(reportJson).not.toContain(fragment);
    }
  });
});

describe("applyLimit", () => {
  const files = [{ relativePath: "c.json" }, { relativePath: "a.json" }, { relativePath: "b/a.json" }];
  it("정렬 후 앞의 N개만 남긴다", () => {
    expect(applyLimit(files, 2).map((f) => f.relativePath)).toEqual(["a.json", "b/a.json"]);
  });
  it("null이면 전체(정렬됨)", () => {
    expect(applyLimit(files, null).map((f) => f.relativePath)).toEqual(["a.json", "b/a.json", "c.json"]);
  });
  it("입력 배열을 변형하지 않는다", () => {
    applyLimit(files, 1);
    expect(files[0]!.relativePath).toBe("c.json");
  });
});
