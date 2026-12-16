import { describe, expect, it } from "vitest";
import { deriveAreaKey, hasNonBlankEntry, parseAchievementStandards } from "./achievementStandard";

describe("deriveAreaKey", () => {
  it.each([
    ["9수01-02", "9수01"],
    ["10수학01-01", "10수학01"],
    ["10공수1-01-01", "10공수1-01"],
    ["12수학Ⅰ03-02", "12수학Ⅰ03"],
    ["12수학Ⅱ01-01", "12수학Ⅱ01"],
    ["12미적01-01", "12미적01"],
  ])("%s → %s", (code, expected) => {
    expect(deriveAreaKey(code)).toBe(expected);
  });

  it.each(["ABC", "9수1-2", "10수학01", ""])("인식하지 못하는 형식 %s는 추측하지 않고 null", (code) => {
    expect(deriveAreaKey(code)).toBeNull();
  });
});

describe("parseAchievementStandards", () => {
  it("코드와 텍스트를 분리하고 areaKey를 붙인다", () => {
    expect(parseAchievementStandards(["[10수학01-01] 합성 성취기준"])).toEqual([
      { code: "10수학01-01", text: "합성 성취기준", areaKey: "10수학01" },
    ]);
  });

  it("대괄호 코드가 없으면 code/areaKey null로 남긴다", () => {
    expect(parseAchievementStandards(["합성 성취기준 설명만 있음"])).toEqual([
      { code: null, text: "합성 성취기준 설명만 있음", areaKey: null },
    ]);
  });

  it("한 문자열에 코드가 두 개면 두 항목으로 나눈다", () => {
    expect(parseAchievementStandards(["[9수01-02] 합성 성취기준 가 [9수01-03] 합성 성취기준 나"])).toEqual([
      { code: "9수01-02", text: "합성 성취기준 가", areaKey: "9수01" },
      { code: "9수01-03", text: "합성 성취기준 나", areaKey: "9수01" },
    ]);
  });

  it("빈/공백 항목을 버리고 null/undefined 입력은 빈 배열", () => {
    expect(parseAchievementStandards([" ", "", "\t"])).toEqual([]);
    expect(parseAchievementStandards(null)).toEqual([]);
    expect(parseAchievementStandards(undefined)).toEqual([]);
  });

  it("코드와 텍스트의 앞뒤 공백을 제거한다", () => {
    expect(parseAchievementStandards(["   [ 12수학Ⅰ03-02 ]   합성 성취기준   "])).toEqual([
      { code: "12수학Ⅰ03-02", text: "합성 성취기준", areaKey: "12수학Ⅰ03" },
    ]);
  });

  it("인식하지 못하는 코드는 code는 남기고 areaKey만 null", () => {
    expect(parseAchievementStandards(["[ABC] 합성"])).toEqual([{ code: "ABC", text: "합성", areaKey: null }]);
  });
});

describe("hasNonBlankEntry", () => {
  it("공백뿐인 2009 성취기준은 없는 것으로 본다", () => {
    expect(hasNonBlankEntry([" "])).toBe(false);
    expect(hasNonBlankEntry(null)).toBe(false);
    expect(hasNonBlankEntry(["[9수01-01] 합성"])).toBe(true);
  });
});
