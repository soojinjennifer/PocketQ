import { describe, expect, it } from "vitest";
import { corpusFromItems, loadFixtureCorpus, makeSyntheticItem } from "../../../test-support/syntheticNormalizedItem";
import { areaKeys2022, codes2022, corpusParserVersion, gradeKey, parseNormalizedJsonl, schoolLevel, sharesAny } from "./corpus";

describe("parseNormalizedJsonl", () => {
  it("합성 코퍼스 fixture 16건을 오류 없이 읽고 itemId 순으로 정렬한다", () => {
    const corpus = loadFixtureCorpus();
    expect(corpus.errors).toEqual([]);
    expect(corpus.items).toHaveLength(16);
    expect(corpus.items.map((item) => item.itemId)).toEqual([...corpus.items.map((item) => item.itemId)].sort());
    expect(corpusParserVersion(corpus)).toBe("sp1-v1");
  });

  it("빈 줄은 무시하고 잘못된 JSON/스키마/중복 itemId는 줄 번호와 사유로 보고한다", () => {
    const a = JSON.stringify(makeSyntheticItem({ itemId: "SYN_B", codes: ["9수01-01"] }));
    const b = JSON.stringify(makeSyntheticItem({ itemId: "SYN_A", codes: ["9수01-01"] }));
    const text = [a, "", "  ", "{not json", JSON.stringify({ itemId: "X" }), b, a, ""].join("\r\n");
    const corpus = parseNormalizedJsonl(text);
    expect(corpus.items.map((item) => item.itemId)).toEqual(["SYN_A", "SYN_B"]);
    expect(corpus.errors).toEqual([
      { line: 4, reason: "JSON_PARSE_ERROR" },
      { line: 5, reason: expect.stringMatching(/^SCHEMA_INVALID: \S+ \(\w+\)$/) as unknown },
      { line: 7, reason: "DUPLICATE_ITEM_ID" },
    ]);
    expect(corpus.errors.map((error) => error.reason).join(" ")).not.toContain("합성");
  });

  it("빈 텍스트는 빈 코퍼스", () => {
    const corpus = parseNormalizedJsonl("");
    expect(corpus.items).toEqual([]);
    expect(corpusParserVersion(corpus)).toBeNull();
  });
});

describe("헬퍼", () => {
  it("codes2022/areaKeys2022는 null 제외·중복 제거·정렬, gradeKey/schoolLevel은 UNKNOWN 대체", () => {
    const item = makeSyntheticItem({ itemId: "SYN_1", codes: ["9수02-01", "9수01-02", "9수01-01", "9수01-02"] });
    expect(codes2022(item)).toEqual(["9수01-01", "9수01-02", "9수02-01"]);
    expect(areaKeys2022(item)).toEqual(["9수01", "9수02"]);
    expect(gradeKey(item)).toBe("중학교 1학년");
    const unknown = makeSyntheticItem({ itemId: "SYN_2", school: null, grade: null });
    expect(gradeKey(unknown)).toBe("UNKNOWN UNKNOWN");
    expect(schoolLevel(unknown)).toBe("UNKNOWN");
    expect(codes2022(unknown)).toEqual([]);
    const withNull = { ...item, standards2022: [{ code: null, text: "합성", areaKey: null }] };
    expect(codes2022(withNull)).toEqual([]);
    expect(corpusFromItems([item]).items).toHaveLength(1);
  });

  it("sharesAny", () => {
    expect(sharesAny(["a", "b"], ["c", "b"])).toBe(true);
    expect(sharesAny(["a"], ["c"])).toBe(false);
    expect(sharesAny([], [])).toBe(false);
  });
});
