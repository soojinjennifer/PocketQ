import { describe, expect, it } from "vitest";
import {
  EVAL_FIXTURE_GOLD,
  corpusFromItems,
  loadFixtureCorpus,
  makeSyntheticItem,
  readFixtureJson,
} from "../../../../test-support/syntheticNormalizedItem";
import { compareCodeUnits } from "../../cli/normalizeAihubItems.core";
import { evalSetSchema } from "../evalSetSchema";
import { fnv1a32 } from "../prng";
import { runFileSchema, validateRunFile } from "../runFileSchema";
import { rankStandardMatch, runStandardMatch } from "./standardMatch";

const corpus = loadFixtureCorpus();
const evalSet = evalSetSchema.parse(readFixtureJson(EVAL_FIXTURE_GOLD));
const item = (itemId: string) => {
  const found = corpus.byId.get(itemId);
  if (found === undefined) throw new Error(itemId);
  return found;
};

describe("rankStandardMatch", () => {
  it("tier 2(코드 공유) → tier 1(areaKey만 공유), 그 안에서 유형 → 난이도 순, 자기 자신 제외", () => {
    const ranked = rankStandardMatch(item("SYN_EVAL_0001"), corpus, 100);
    expect(ranked).toEqual([
      { itemId: "SYN_EVAL_0002", score: 2 },
      { itemId: "SYN_EVAL_0003", score: 2 },
      { itemId: "SYN_EVAL_0008", score: 2 },
      { itemId: "SYN_EVAL_0005", score: 1 },
      { itemId: "SYN_EVAL_0016", score: 1 },
      { itemId: "SYN_EVAL_0004", score: 1 },
    ]);
  });

  it("depth로 자르고, 2022 코드가 없는 쿼리는 빈 결과", () => {
    expect(rankStandardMatch(item("SYN_EVAL_0001"), corpus, 2).map((entry) => entry.itemId)).toEqual([
      "SYN_EVAL_0002",
      "SYN_EVAL_0003",
    ]);
    expect(rankStandardMatch(item("SYN_EVAL_0014"), corpus, 100)).toEqual([]);
  });

  it("같은 학년이 유형보다 먼저, 모든 속성이 같으면 fnv1a32(쿼리\\0후보) 오름차순", () => {
    const query = makeSyntheticItem({ itemId: "SYN_Q", codes: ["9수01-01"] });
    const otherGrade = makeSyntheticItem({ itemId: "SYN_G", codes: ["9수01-01"], grade: "2학년" });
    const otherType = makeSyntheticItem({ itemId: "SYN_T", codes: ["9수01-01"], problemType: "객관식" });
    const twins = ["SYN_T1", "SYN_T2", "SYN_T3", "SYN_T4", "SYN_T5"].map((itemId) => makeSyntheticItem({ itemId, codes: ["9수01-01"] }));
    const local = corpusFromItems([query, otherGrade, otherType, ...twins]);
    const expectedTwins = twins
      .map((twin) => twin.itemId)
      .sort((a, b) => fnv1a32(`SYN_Q\u0000${a}`) - fnv1a32(`SYN_Q\u0000${b}`) || compareCodeUnits(a, b));
    expect(rankStandardMatch(query, local, 100).map((entry) => entry.itemId)).toEqual([...expectedTwins, "SYN_T", "SYN_G"]);
  });
});

describe("runStandardMatch", () => {
  it("모든 쿼리(미라벨 포함)를 queryId 순으로, 결정적, 런 스키마/검증 통과", () => {
    const run = runStandardMatch(evalSet, corpus, { depth: 100 });
    expect(run.runId).toBe("standard-match-v1");
    expect(run.params).toEqual({ method: "standard-match", depth: 100, restrictArea: false });
    expect(run.results.map((result) => result.queryId)).toEqual(["q1", "q2", "q3", "q4", "q5", "q6"]);
    expect(runFileSchema.parse(run)).toEqual(run);
    expect(validateRunFile(run, corpus, evalSet)).toMatchObject({ ok: true, selfInResults: 0 });
    expect(JSON.stringify(runStandardMatch(evalSet, corpus, { depth: 100 }))).toBe(JSON.stringify(run));
    for (const result of run.results) {
      const queryItemId = evalSet.queries.find((query) => query.queryId === result.queryId)?.itemId;
      expect(result.ranked.some((entry) => entry.itemId === queryItemId)).toBe(false);
    }
    expect(runStandardMatch(evalSet, corpus, { depth: 3, runId: "custom" }).runId).toBe("custom");
  });
});
