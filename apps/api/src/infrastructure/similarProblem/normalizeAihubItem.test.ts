import { describe, expect, it } from "vitest";
import { aihubLabelSchema, parseAihubLabelText, type AihubLabel } from "./aihubLabelSchema";
import { normalizeAihubItem } from "./normalizeAihubItem";
import { normalizedItemSchema } from "./normalizedItemSchema";

/**
 * 합성 라벨 빌더(테스트 전용). 실제 AI Hub 문항 텍스트를 쓰지 않는다 — 구조만 흉내 낸다.
 */
interface SyntheticSegment {
  className: string;
  texts: Array<string | null>;
  classNum?: number | string;
}

const CLEAN_SEGMENTS: SyntheticSegment[] = [
  { className: "문항(텍스트)", texts: ["합성 문항: $x+1=3$일 때 $x$의 값을 구하시오."] },
  { className: "정답(텍스트)", texts: ["$2$"] },
  { className: "해설(텍스트)", texts: ["합성 해설: $x=3-1=2$"] },
];

function buildSyntheticLabel(
  overrides: {
    itemId?: string;
    segments?: SyntheticSegment[];
    difficulty?: unknown;
    problemType?: unknown;
    revisionYear?: unknown;
    s2009?: string[];
    s2015?: string[];
    s2022?: string[];
  } = {},
): unknown {
  return {
    raw_data_info: {
      raw_data_name: "synthetic-raw-0000",
      date: "2026-01-01",
      publisher: "합성출판사",
      publication_year: "2026-01-01",
      school: "고등학교",
      grade: "1학년",
      semester: "1학기",
      subject: "수학",
      revision_year: overrides.revisionYear ?? "2015",
    },
    source_data_info: {
      source_data_name: overrides.itemId ?? "SYN_TEST_000001",
      "2009_achievement_standard": overrides.s2009 ?? [" "],
      "2015_achievement_standard": overrides.s2015 ?? ["[10수학01-01] 합성 성취기준"],
      "2022_achievement_standard": overrides.s2022 ?? ["[10공수1-01-01] 합성 성취기준"],
      level_of_difficulty: overrides.difficulty ?? "중",
      types_of_problems: overrides.problemType ?? "주관식",
    },
    learning_data_info: (overrides.segments ?? CLEAN_SEGMENTS).map((segment) => ({
      class_num: segment.classNum ?? 1,
      class_name: segment.className,
      class_info_list: segment.texts.map((text) => ({
        Type: "bounding_box",
        Type_value: [
          [0.1, 0.2],
          [0.3, 0.4],
        ],
        text_description: text,
      })),
    })),
  };
}

function normalize(raw: unknown, sourceFile = "SYN_TEST_000001.json") {
  const label: AihubLabel = aihubLabelSchema.parse(raw);
  return normalizeAihubItem(label, sourceFile);
}

describe("normalizeAihubItem", () => {
  it("깨끗한 합성 라벨은 플래그 없이 정규화되고 스키마를 통과한다", () => {
    const { record, stats } = normalize(buildSyntheticLabel());
    expect(record.qualityFlags).toEqual([]);
    expect(normalizedItemSchema.safeParse(record).success).toBe(true);
    expect(record).toMatchObject({
      itemId: "SYN_TEST_000001",
      sourceFile: "SYN_TEST_000001.json",
      dataset: "AIHUB_71859",
      school: "고등학교",
      grade: "1학년",
      publisher: "합성출판사",
      difficulty: "중",
      problemType: "주관식",
      answerText: "$2$",
      standards2015: [{ code: "10수학01-01", text: "합성 성취기준", areaKey: "10수학01" }],
      standards2022: [{ code: "10공수1-01-01", text: "합성 성취기준", areaKey: "10공수1-01" }],
      contentSources: { problem: "TEXT", answer: "TEXT", wrongChoice: "NONE", solution: "TEXT" },
      parserVersion: "sp1-v1",
    });
    expect(stats).toEqual({ unknownClassNames: [], classNumDistinctCount: 1, hasNonBlank2009Standard: false });
  });

  it("회귀: 정답(텍스트)만 있어도 정답을 읽는다(예전 파서는 정답(이미지)만 읽었다)", () => {
    const { record } = normalize(buildSyntheticLabel());
    expect(record.answerText).toBe("$2$");
    expect(record.qualityFlags).not.toContain("MISSING_ANSWER");
  });

  it("정답(이미지)만 있으면 IMAGE", () => {
    const { record } = normalize(
      buildSyntheticLabel({
        segments: [CLEAN_SEGMENTS[0]!, { className: "정답(이미지)", texts: ["$7$"] }, CLEAN_SEGMENTS[2]!],
      }),
    );
    expect(record.answerText).toBe("$7$");
    expect(record.contentSources.answer).toBe("IMAGE");
  });

  it("텍스트/이미지가 섞이면 문서 순서대로 이어 붙이고 MIXED (class_num으로 정렬하지 않음)", () => {
    const { record, stats } = normalize(
      buildSyntheticLabel({
        segments: [
          { className: "문항(이미지)", texts: ["합성 문항 둘째 줄이 먼저 온다"], classNum: 3 },
          { className: "문항(텍스트)", texts: ["합성 문항 첫째 줄", "합성 문항 셋째 줄"], classNum: 1 },
          CLEAN_SEGMENTS[1]!,
          CLEAN_SEGMENTS[2]!,
        ],
      }),
    );
    expect(record.problemText).toBe("합성 문항 둘째 줄이 먼저 온다\n합성 문항 첫째 줄\n합성 문항 셋째 줄");
    expect(record.contentSources.problem).toBe("MIXED");
    expect(stats.classNumDistinctCount).toBe(2);
  });

  it("해설(이미지)도 해설로 모은다", () => {
    const { record } = normalize(
      buildSyntheticLabel({
        segments: [CLEAN_SEGMENTS[0]!, CLEAN_SEGMENTS[1]!, { className: "해설(이미지)", texts: ["합성 해설 이미지"] }],
      }),
    );
    expect(record.solutionText).toBe("합성 해설 이미지");
    expect(record.contentSources.solution).toBe("IMAGE");
  });

  it("오답은 세그먼트마다 배열 원소 하나", () => {
    const { record } = normalize(
      buildSyntheticLabel({
        problemType: "객관식",
        segments: [
          ...CLEAN_SEGMENTS,
          { className: "오답(텍스트)", texts: ["$1$", "$3$"] },
          { className: "오답(이미지)", texts: ["$4$"] },
        ],
      }),
    );
    expect(record.wrongChoiceTexts).toEqual(["$1$", "$3$", "$4$"]);
    expect(record.contentSources.wrongChoice).toBe("MIXED");
    expect(record.qualityFlags).toEqual([]);
  });

  it("공백뿐/null인 text_description은 무시한다", () => {
    const { record } = normalize(
      buildSyntheticLabel({
        segments: [
          CLEAN_SEGMENTS[0]!,
          { className: "정답(이미지)", texts: ["   ", null, "\n\t"] },
          { className: "정답(텍스트)", texts: ["  $2$  "] },
          CLEAN_SEGMENTS[2]!,
        ],
      }),
    );
    expect(record.answerText).toBe("$2$");
    expect(record.contentSources.answer).toBe("TEXT");
  });

  it("역할 내용이 전혀 없으면 null + MISSING_* 플래그", () => {
    const { record } = normalize(buildSyntheticLabel({ segments: [CLEAN_SEGMENTS[0]!] }));
    expect(record.answerText).toBeNull();
    expect(record.solutionText).toBeNull();
    expect(record.qualityFlags).toEqual(["MISSING_ANSWER", "MISSING_SOLUTION"]);
  });

  it("LaTeX는 바이트 그대로 보존한다(NFC 정규화나 수식 변환 없음)", () => {
    const latex = "합성 문항: $\\frac{1}{2} + \\sqrt{x^{2}} \\le \\left( a \\right)$, 분해형 한글 가 포함";
    const { record } = normalize(
      buildSyntheticLabel({ segments: [{ className: "문항(텍스트)", texts: [latex] }, CLEAN_SEGMENTS[1]!, CLEAN_SEGMENTS[2]!] }),
    );
    expect(Buffer.from(record.problemText ?? "", "utf-8").equals(Buffer.from(latex, "utf-8"))).toBe(true);
  });

  it("bbox/Type_value/raw_data_name/date/publication_year 키를 남기지 않는다", () => {
    const { record } = normalize(buildSyntheticLabel());
    const json = JSON.stringify(record);
    for (const key of ["Type_value", "bbox", "raw_data_name", "date", "publication_year", "class_num", "2009"]) {
      expect(json).not.toContain(key);
    }
  });

  it("알 수 없는 class_name은 내용을 쓰지 않고 UNKNOWN_CLASS_NAME", () => {
    const { record, stats } = normalize(
      buildSyntheticLabel({ segments: [...CLEAN_SEGMENTS, { className: "그림(텍스트)", texts: ["합성 미사용 내용"] }] }),
    );
    expect(record.qualityFlags).toEqual(["UNKNOWN_CLASS_NAME"]);
    expect(JSON.stringify(record)).not.toContain("합성 미사용 내용");
    expect(stats.unknownClassNames).toEqual(["그림(텍스트)"]);
  });

  it("class_name 안팎 공백은 허용한다", () => {
    const { record } = normalize(
      buildSyntheticLabel({ segments: [CLEAN_SEGMENTS[0]!, { className: " 정답 ( 텍스트 ) ", texts: ["$2$"] }, CLEAN_SEGMENTS[2]!] }),
    );
    expect(record.answerText).toBe("$2$");
  });

  it("enum 밖의 난이도는 null + INVALID_METADATA", () => {
    const { record } = normalize(buildSyntheticLabel({ difficulty: "최상" }));
    expect(record.difficulty).toBeNull();
    expect(record.qualityFlags).toEqual(["INVALID_METADATA"]);
  });

  it("숫자 revision_year는 문자열로 바꾼다", () => {
    const { record } = normalize(buildSyntheticLabel({ revisionYear: 2015 }));
    expect(record.revisionYear).toBe("2015");
  });

  it("비어 있지 않은 2009 성취기준은 저장하지 않고 통계로만 센다", () => {
    const { record, stats } = normalize(buildSyntheticLabel({ s2009: ["[9수01-01] 합성"] }));
    expect(stats.hasNonBlank2009Standard).toBe(true);
    expect(Object.keys(record)).not.toContain("standards2009");
  });
});

describe("parseAihubLabelText", () => {
  it("선행 BOM을 제거하고 파싱한다", () => {
    const result = parseAihubLabelText(`﻿${JSON.stringify(buildSyntheticLabel())}`);
    expect(result.ok).toBe(true);
  });

  it("JSON 문법 오류는 원문 없이 INVALID_JSON", () => {
    expect(parseAihubLabelText('{"합성 비밀 문항": ')).toEqual({ ok: false, reason: "INVALID_JSON" });
  });

  it("스키마 오류는 경로와 코드만 담는다", () => {
    const result = parseAihubLabelText(JSON.stringify({ source_data_info: { source_data_name: "X" }, learning_data_info: "합성" }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/^SCHEMA_INVALID: learning_data_info \(invalid_type\)$/);
    }
  });
});

describe("normalizedItemSchema", () => {
  it("절대경로 sourceFile과 MISSING 플래그 불일치를 거부한다", () => {
    const { record } = normalize(buildSyntheticLabel());
    expect(normalizedItemSchema.safeParse({ ...record, sourceFile: "/abs/path.json" }).success).toBe(false);
    expect(normalizedItemSchema.safeParse({ ...record, answerText: null }).success).toBe(false);
    expect(normalizedItemSchema.safeParse({ ...record, qualityFlags: ["NO_2022_STANDARD", "MISSING_SOLUTION"] }).success).toBe(
      false,
    );
  });
});
