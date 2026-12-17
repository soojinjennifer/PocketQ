import { describe, expect, it } from "vitest";
import {
  EVAL_FIXTURE_GOLD,
  corpusFromItems,
  loadFixtureCorpus,
  makeSyntheticItem,
  readFixtureJson,
} from "../../../../test-support/syntheticNormalizedItem";
import { areaKeys2022 } from "../corpus";
import { evalSetSchema, type EvalSet } from "../evalSetSchema";
import { runFileSchema, validateRunFile } from "../runFileSchema";
import { buildLexicalIndex, charNgrams, createLexicalSearcher, normalizeLexicalText, runLexical } from "./lexicalTfidf";

const corpus = loadFixtureCorpus();
const evalSet = evalSetSchema.parse(readFixtureJson(EVAL_FIXTURE_GOLD));
const searcher = createLexicalSearcher(buildLexicalIndex(corpus));
const item = (itemId: string) => {
  const found = corpus.byId.get(itemId);
  if (found === undefined) throw new Error(itemId);
  return found;
};

describe("정규화와 n-gram", () => {
  it("NFKC → 소문자 → $ 제거 → 공백 축약 → trim", () => {
    expect(normalizeLexicalText("  $X^2$ \n\t ＋ Ａb  ")).toBe("x^2 + ab");
  });

  it("코드포인트 기준 2-gram/3-gram(공백 포함)", () => {
    expect(charNgrams("a b")).toEqual(["a ", "a b", " b"]);
    expect(charNgrams("가")).toEqual([]);
    expect(charNgrams("𝑥y")).toEqual(["𝑥y"]);
  });
});

describe("lexical 검색", () => {
  it("같은 텍스트 문항이 score 1로 1위, 자기 자신 제외", () => {
    const ranked = searcher.search(item("SYN_EVAL_0010"), 100, false);
    expect(ranked[0]).toEqual({ itemId: "SYN_EVAL_0012", score: 1 });
    expect(ranked.some((entry) => entry.itemId === "SYN_EVAL_0010")).toBe(false);
    expect(ranked.some((entry) => entry.itemId === "SYN_EVAL_0015")).toBe(false);
    const scores = ranked.map((entry) => entry.score ?? 0);
    expect(scores.every((score) => score > 0)).toBe(true);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
  });

  it("problemText가 null이면 빈 결과, depth로 자른다", () => {
    expect(searcher.search(item("SYN_EVAL_0015"), 100, false)).toEqual([]);
    expect(searcher.search(item("SYN_EVAL_0001"), 3, false)).toHaveLength(3);
  });

  it("restrictArea면 areaKey를 공유하는 문항만", () => {
    const ranked = searcher.search(item("SYN_EVAL_0001"), 100, true);
    expect(ranked.length).toBeGreaterThan(0);
    for (const entry of ranked) expect(areaKeys2022(item(entry.itemId))).toContain("9수01");
    expect(searcher.search(item("SYN_EVAL_0001"), 100, false).length).toBeGreaterThan(ranked.length);
  });

  it("동점은 itemId 오름차순", () => {
    const local = corpusFromItems(
      ["SYN_Q", "SYN_B", "SYN_A"].map((itemId) => makeSyntheticItem({ itemId, problemText: "abcd efg" })),
    );
    const ranked = createLexicalSearcher(buildLexicalIndex(local)).search(makeSyntheticItem({ itemId: "SYN_Q", problemText: "abcd efg" }), 10, false);
    expect(ranked).toEqual([
      { itemId: "SYN_A", score: 1 },
      { itemId: "SYN_B", score: 1 },
    ]);
  });

  it("작은 코사인 손계산: D1='ab', D2='abc', D3='xy'", () => {
    const local = corpusFromItems([
      makeSyntheticItem({ itemId: "D1", problemText: "ab" }),
      makeSyntheticItem({ itemId: "D2", problemText: "abc" }),
      makeSyntheticItem({ itemId: "D3", problemText: "xy" }),
    ]);
    // N=3. 용어: D1{ab}, D2{ab, bc, abc}, D3{xy}. df(ab)=2 → idf = ln(4/3)+1, df=1 → idf = ln(2)+1. tf=1 → tf'=1.
    // cos(D1, D2) = idf_ab / sqrt(idf_ab² + 2·idf_1²) ≈ 0.4736296, D3와는 공유 용어 없음(score 0 → 제외).
    const idfAb = Math.log(4 / 3) + 1;
    const idf1 = Math.log(2) + 1;
    const expected = idfAb / Math.sqrt(idfAb ** 2 + 2 * idf1 ** 2);
    expect(expected).toBeCloseTo(0.4736296, 6);
    const d1 = local.byId.get("D1");
    if (d1 === undefined) throw new Error("D1");
    const ranked = createLexicalSearcher(buildLexicalIndex(local)).search(d1, 10, false);
    expect(ranked).toEqual([{ itemId: "D2", score: Math.round(expected * 1e6) / 1e6 }]);
  });
});

describe("runLexical", () => {
  it("결정적, 런 스키마/검증 통과, params 기록, 기본 runId", () => {
    const run = runLexical(evalSet, corpus, { depth: 100, restrictArea: false });
    expect(run.runId).toBe("lexical-tfidf-v1");
    expect(run.params).toMatchObject({ method: "lexical", depth: 100, restrictArea: false, ngram: "char-2,3" });
    expect(runFileSchema.parse(run)).toEqual(run);
    expect(validateRunFile(run, corpus, evalSet)).toMatchObject({ ok: true, selfInResults: 0 });
    expect(JSON.stringify(runLexical(evalSet, corpus, { depth: 100, restrictArea: false }))).toBe(JSON.stringify(run));
    expect(runLexical(evalSet, corpus, { depth: 5, restrictArea: true }).runId).toBe("lexical-tfidf-area-v1");
  });

  it("미라벨 쿼리도 결과를 만들고 빈 텍스트 쿼리는 ranked []", () => {
    const withEmpty: EvalSet = {
      ...evalSet,
      queries: [...evalSet.queries, { queryId: "q-empty", itemId: "SYN_EVAL_0015", labeler: null, labeledAt: null, labels: [] }],
    };
    const run = runLexical(withEmpty, corpus, { depth: 10, restrictArea: false });
    expect(run.results.find((result) => result.queryId === "q-empty")?.ranked).toEqual([]);
    expect(run.results.find((result) => result.queryId === "q5")?.ranked.length).toBeGreaterThan(0);
  });
});
