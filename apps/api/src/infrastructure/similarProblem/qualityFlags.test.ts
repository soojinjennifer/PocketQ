import { describe, expect, it } from "vitest";
import type { AchievementStandard } from "./normalizedItemSchema";
import {
  CHOICE_REFERENCE_REGEX,
  SHORT_STEM_MIN_CHARS,
  computeItemQualityFlags,
  hasChoiceContent,
  hasPlaceholder,
  isLatexUnbalanced,
  type QualityFlagInput,
} from "./qualityFlags";

const STANDARD_2015: AchievementStandard = { code: "10수학01-01", text: "합성 성취기준", areaKey: "10수학01" };
const STANDARD_2022: AchievementStandard = { code: "10공수1-01-01", text: "합성 성취기준", areaKey: "10공수1-01" };

function cleanInput(overrides: Partial<QualityFlagInput> = {}): QualityFlagInput {
  return {
    problemText: "합성 문항: $x+1=3$일 때 $x$의 값을 구하시오.",
    answerText: "$2$",
    wrongChoiceTexts: [],
    solutionText: "합성 해설: $x=2$",
    difficulty: "중",
    problemType: "주관식",
    standards2015: [STANDARD_2015],
    standards2022: [STANDARD_2022],
    hasUnknownClassName: false,
    ...overrides,
  };
}

describe("computeItemQualityFlags", () => {
  it("깨끗한 입력은 플래그가 없다", () => {
    expect(computeItemQualityFlags(cleanInput())).toEqual([]);
  });

  it.each([
    ["MISSING_PROBLEM", { problemText: null }],
    ["MISSING_ANSWER", { answerText: null }],
    ["MISSING_SOLUTION", { solutionText: null }],
    ["SHORT_STEM", { problemText: "합성 문항 아홉자" }],
    ["CHOICES_REFERENCED_BUT_ABSENT", { problemText: "합성 문항: 다음 중 옳은 것은?" }],
    ["PLACEHOLDER_IN_TEXT", { solutionText: "합성 해설: $\\square$1 에서 시작" }],
    ["UNBALANCED_LATEX", { answerText: "$a" }],
    ["NO_2022_STANDARD", { standards2022: [] }],
    ["UNPARSEABLE_STANDARD_CODE", { standards2015: [{ code: "ABC", text: "합성", areaKey: null }] }],
    ["INVALID_METADATA", { difficulty: null }],
    ["UNKNOWN_CLASS_NAME", { hasUnknownClassName: true }],
  ] as const)("%s 플래그가 전용 케이스에서 켜진다", (flag, overrides) => {
    expect(computeItemQualityFlags(cleanInput(overrides))).toEqual([flag]);
  });

  it("problemType이 없어도 INVALID_METADATA", () => {
    expect(computeItemQualityFlags(cleanInput({ problemType: null }))).toEqual(["INVALID_METADATA"]);
  });

  it("코드가 없는 성취기준 항목도 UNPARSEABLE_STANDARD_CODE", () => {
    expect(
      computeItemQualityFlags(cleanInput({ standards2022: [{ code: null, text: "합성", areaKey: null }] })),
    ).toEqual(["UNPARSEABLE_STANDARD_CODE"]);
  });

  it("SHORT_STEM 경계: 공백 제외 9자는 켜지고 10자는 꺼진다", () => {
    expect(SHORT_STEM_MIN_CHARS).toBe(10);
    expect(computeItemQualityFlags(cleanInput({ problemText: "가나다 라마바 사아자" }))).toContain("SHORT_STEM");
    expect(computeItemQualityFlags(cleanInput({ problemText: "가나다 라마바 사아자차" }))).not.toContain("SHORT_STEM");
  });

  it("발문이 없으면 SHORT_STEM/CHOICES 대신 MISSING_PROBLEM만", () => {
    expect(computeItemQualityFlags(cleanInput({ problemText: null, problemType: "객관식" }))).toEqual([
      "MISSING_PROBLEM",
    ]);
  });

  it("객관식이면 보기 참조 문구가 없어도 선택지 존재 여부를 검사한다", () => {
    expect(computeItemQualityFlags(cleanInput({ problemType: "객관식" }))).toEqual([
      "CHOICES_REFERENCED_BUT_ABSENT",
    ]);
    expect(computeItemQualityFlags(cleanInput({ problemType: "객관식", wrongChoiceTexts: ["$1$"] }))).toEqual([]);
  });

  it("플래그는 QUALITY_FLAGS 순서로 정렬된다", () => {
    expect(computeItemQualityFlags(cleanInput({ answerText: null, problemText: "짧음", standards2022: [] }))).toEqual([
      "MISSING_ANSWER",
      "SHORT_STEM",
      "NO_2022_STANDARD",
    ]);
  });
});

describe("hasPlaceholder", () => {
  it.each(["$\\square$1", "\\square 2", "□3", "합성 해설 $\\square$ 4"])("양성: %s", (text) => {
    expect(hasPlaceholder(text)).toBe(true);
  });
  it.each(["$\\square$는 빈칸이다", "□ 안에 알맞은 수", "합성 문항"])("음성: %s", (text) => {
    expect(hasPlaceholder(text)).toBe(false);
  });
});

describe("isLatexUnbalanced", () => {
  it.each(["$a", "{", "\\[ x", "\\begin{cases} x", "}{", "\\( x"])("양성: %s", (text) => {
    expect(isLatexUnbalanced(text)).toBe(true);
  });
  it.each(["$$x$$", "\\{a\\}", "a \\\\ b", "\\$5", "\\[x\\]", "$\\frac{1}{2}$", "\\begin{cases} x \\end{cases}"])(
    "음성: %s",
    (text) => {
      expect(isLatexUnbalanced(text)).toBe(false);
    },
  );
});

describe("CHOICES 판정", () => {
  it.each(["다음 중 옳은 것은?", "다음 보기 중 고르시오", "<보기>에서", "〈보기〉에서", "옳은 것을 고르면?", "모두 고른 것은?"])(
    "보기 참조 문구 양성: %s",
    (text) => {
      expect(CHOICE_REFERENCE_REGEX.test(text)).toBe(true);
    },
  );
  it.each(["합성 문항: $x$의 값을 구하시오.", "다음을 계산하시오."])("보기 참조 문구 음성: %s", (text) => {
    expect(CHOICE_REFERENCE_REGEX.test(text)).toBe(false);
  });

  it("서로 다른 ①~⑤ 2개 이상이면 선택지 있음", () => {
    expect(hasChoiceContent("① $1$ ② $2$", [])).toBe(true);
    expect(hasChoiceContent("① $1$ ① $2$", [])).toBe(false);
  });
  it("서로 다른 ㄱ/ㄴ 보기 표지 2개 이상이면 선택지 있음", () => {
    expect(hasChoiceContent("<보기> ㄱ. 합성 ㄴ) 합성", [])).toBe(true);
    expect(hasChoiceContent("<보기> ㄱ. 합성", [])).toBe(false);
  });
  it("오답 텍스트가 있으면 선택지 있음", () => {
    expect(hasChoiceContent("다음 중 옳은 것은?", ["$1$"])).toBe(true);
  });
  it("보기 참조 + 선택지 없음이면 플래그, 선택지 있으면 플래그 없음", () => {
    expect(computeItemQualityFlags(cleanInput({ problemText: "합성 문항: <보기>에서 옳은 것을 모두 고른 것은?" }))).toEqual([
      "CHOICES_REFERENCED_BUT_ABSENT",
    ]);
    expect(
      computeItemQualityFlags(cleanInput({ problemText: "합성 문항: 다음 중 옳은 것은? ① $1$ ② $2$ ③ $3$" })),
    ).toEqual([]);
  });
});
