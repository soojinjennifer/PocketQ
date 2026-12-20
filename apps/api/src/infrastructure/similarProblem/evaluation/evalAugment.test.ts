import path from "node:path";
import { describe, expect, it } from "vitest";
import { EVAL_FIXTURE_DIR, loadFixtureCorpus, readFixtureJson } from "../../../test-support/syntheticNormalizedItem";
import { augmentEvalSet, defaultAugmentedVersion, labeledQueriesNotCoveringPool, poolSizeStats } from "./evalAugment";
import { acceptedPreviousEvalSetVersions, evalSetSchema, type EvalSet } from "./evalSetSchema";
import { runFileSchema, validateRunFile, type RunFile } from "./runFileSchema";
import { validateEvalSet } from "./validateEvalSet";

const AUGMENT_DIR = path.join(EVAL_FIXTURE_DIR, "augment");
const corpus = loadFixtureCorpus();
const pool = (): EvalSet => evalSetSchema.parse(readFixtureJson(path.join(AUGMENT_DIR, "evalset.pool.json")));
const runA = (): RunFile => runFileSchema.parse(readFixtureJson(path.join(AUGMENT_DIR, "run.aug-a.json")));
const runB = (): RunFile => runFileSchema.parse(readFixtureJson(path.join(AUGMENT_DIR, "run.aug-b.json")));
const E = (n: number): string => `SYN_EVAL_${String(n).padStart(4, "0")}`;
const candidateIds = (evalSet: EvalSet, queryId: string): string[] | undefined =>
  evalSet.queries.find((query) => query.queryId === queryId)?.candidates?.map((candidate) => candidate.itemId);

describe("augment fixture", () => {
  it("합성 평가셋·런이 스키마와 검증을 통과한다", () => {
    expect(validateEvalSet(pool(), corpus).errors).toEqual([]);
    for (const run of [runA(), runB()]) expect(validateRunFile(run, corpus, pool()).ok).toBe(true);
  });
});

describe("augmentEvalSet", () => {
  const result = augmentEvalSet(pool(), [runA(), runB()], { depth: 3, newEvalSetVersion: "sp2-synthetic-pool.p1" });

  it("depth 3: 런 top-3 합집합, 자기 자신·기존 후보 제외, 새 후보는 RETRIEVED_TOP_K, 보강 쿼리만 itemId 정렬", () => {
    expect(result.changed).toBe(true);
    const out = result.evalSet;
    expect(out.queries.find((query) => query.queryId === "qa")?.candidates).toEqual([
      { itemId: E(2), reason: "SAME_STANDARD_CODE" },
      { itemId: E(3), reason: "SAME_AREA_KEY" },
      { itemId: E(4), reason: "RETRIEVED_TOP_K" },
      { itemId: E(5), reason: "RETRIEVED_TOP_K" },
      { itemId: E(12), reason: "RETRIEVED_TOP_K" },
    ]);
    expect(candidateIds(out, "qb")).toEqual([E(7), E(10)]);
    expect(out.queries.find((query) => query.queryId === "qc")).toEqual(pool().queries[2]);
    expect(out.queries.map((query) => query.queryId)).toEqual(["qa", "qb", "qc"]);
  });

  it("기존 필드(라벨·labeler·labeledAt·split·notes·기존 후보 항목)·최상위 필드 불변, 계보 추가", () => {
    const input = pool();
    const out = result.evalSet;
    input.queries.forEach((query, index) => {
      const after = out.queries[index];
      expect({ ...after, candidates: undefined }).toEqual({ ...query, candidates: undefined });
      for (const candidate of query.candidates ?? []) expect(after?.candidates).toContainEqual(candidate);
    });
    expect(out.evalSetVersion).toBe("sp2-synthetic-pool.p1");
    expect(Object.keys(out)).toEqual([
      "schemaVersion",
      "evalSetVersion",
      "dataset",
      "corpusParserVersion",
      "generator",
      "augmentations",
      "queries",
    ]);
    expect({ ...out, evalSetVersion: input.evalSetVersion, augmentations: undefined, queries: [] }).toEqual({
      ...input,
      augmentations: undefined,
      queries: [],
    });
    expect(out.augmentations).toEqual([
      {
        tool: "similar:eval-augment",
        fromEvalSetVersion: "sp2-synthetic-pool",
        depth: 3,
        runs: [
          { runId: "syn-aug-a", corpusParserVersion: "sp1-v1", candidatesAdded: 2 },
          { runId: "syn-aug-b", corpusParserVersion: "sp1-v1", candidatesAdded: 3 },
        ],
        candidatesAdded: 4,
      },
    ]);
    expect(evalSetSchema.parse(out)).toEqual(out);
    expect(validateEvalSet(out, corpus).errors).toEqual([]);
    expect(acceptedPreviousEvalSetVersions(out)).toEqual(["sp2-synthetic-pool"]);
    expect(input).toEqual(pool());
  });

  it("보고(개수·queryId만)", () => {
    expect(result.report).toEqual({
      evalSetVersionIn: "sp2-synthetic-pool",
      evalSetVersionOut: "sp2-synthetic-pool.p1",
      depth: 3,
      changed: true,
      runs: [
        { runId: "syn-aug-a", resultsInEvalSet: 3, resultsNotInEvalSet: 1, queriesMissingFromRun: 0, candidatesAdded: 2, uniqueAdded: 1 },
        { runId: "syn-aug-b", resultsInEvalSet: 1, resultsNotInEvalSet: 0, queriesMissingFromRun: 1, candidatesAdded: 3, uniqueAdded: 2 },
      ],
      totalAdded: 4,
      queriesAugmented: 2,
      queriesWithoutPool: 1,
      selfSkipped: 1,
      poolSize: { before: { min: 1, median: 1.5, max: 2 }, after: { min: 2, median: 3.5, max: 5 } },
      poolSizeDistributionAfter: { "2": 1, "5": 1 },
      labeledQueriesNotCoveringPool: { before: { count: 0, queryIds: [] }, after: { count: 1, queryIds: ["qa"] } },
      labeledQueriesNoLongerCovering: { count: 1, queryIds: ["qa"] },
    });
    expect(JSON.stringify(result.report)).not.toContain("합성");
  });

  it("depth 10이면 qa에 5위(SYN_EVAL_0008)도 추가, depth 1이면 자기 자신만 있는 런은 0개", () => {
    const deep = augmentEvalSet(pool(), [runA(), runB()], { depth: 10, newEvalSetVersion: "v.p1" });
    expect(candidateIds(deep.evalSet, "qa")).toEqual([E(2), E(3), E(4), E(5), E(8), E(12)]);
    expect(deep.report.totalAdded).toBe(5);
    const input = pool();
    const shallow = augmentEvalSet(input, [runA()], { depth: 1, newEvalSetVersion: "v.p1" });
    expect(shallow.changed).toBe(false);
    expect(shallow.report.selfSkipped).toBe(1);
    expect(shallow.report.evalSetVersionOut).toBe("sp2-synthetic-pool");
    expect(shallow.evalSet).toBe(input);
  });

  it("런 순서 무관·재실행 바이트 동일·augment(augment(x)) = augment(x)(changed=false, 버전·계보 그대로)", () => {
    const options = { depth: 3, newEvalSetVersion: "sp2-synthetic-pool.p1" };
    const forward = JSON.stringify(augmentEvalSet(pool(), [runA(), runB()], options));
    expect(JSON.stringify(augmentEvalSet(pool(), [runB(), runA()], options))).toBe(forward);
    expect(JSON.stringify(augmentEvalSet(pool(), [runA(), runB()], options))).toBe(forward);
    const again = augmentEvalSet(result.evalSet, [runA(), runB()], { depth: 3, newEvalSetVersion: "sp2-synthetic-pool.p2" });
    expect(again.changed).toBe(false);
    expect(again.evalSet).toBe(result.evalSet);
    expect(again.report.totalAdded).toBe(0);
    expect(again.report.evalSetVersionOut).toBe("sp2-synthetic-pool.p1");
    expect(again.report.labeledQueriesNoLongerCovering).toEqual({ count: 0, queryIds: [] });
  });

  it("빈 후보 배열([])도 보강하고, 두 번째 보강은 계보를 이어 붙인다", () => {
    const input = pool();
    const emptyPool: EvalSet = {
      ...input,
      queries: input.queries.map((query) => (query.queryId === "qb" ? { ...query, candidates: [] } : query)),
    };
    const first = augmentEvalSet(emptyPool, [runA()], { depth: 1, newEvalSetVersion: "sp2-synthetic-pool.p1" });
    expect(candidateIds(first.evalSet, "qb")).toEqual([E(7)]);
    const second = augmentEvalSet(first.evalSet, [runB()], { depth: 3, newEvalSetVersion: defaultAugmentedVersion(first.evalSet) });
    expect(second.evalSet.evalSetVersion).toBe("sp2-synthetic-pool.p2");
    expect(second.evalSet.augmentations?.map((entry) => entry.fromEvalSetVersion)).toEqual(["sp2-synthetic-pool", "sp2-synthetic-pool.p1"]);
    expect(acceptedPreviousEvalSetVersions(second.evalSet)).toEqual(["sp2-synthetic-pool", "sp2-synthetic-pool.p1"]);
    expect(validateEvalSet(second.evalSet, corpus).errors).toEqual([]);
  });
});

describe("보조 함수", () => {
  it("defaultAugmentedVersion: <in>.p<N>, 기존 .p<N> 접미사는 바꾼다", () => {
    expect(defaultAugmentedVersion({ evalSetVersion: "sp2-draft-s1" })).toBe("sp2-draft-s1.p1");
    expect(defaultAugmentedVersion({ evalSetVersion: "sp2-draft-s1.p1", augmentations: [augmentationFrom("sp2-draft-s1")] })).toBe(
      "sp2-draft-s1.p2",
    );
    expect(defaultAugmentedVersion({ evalSetVersion: "custom", augmentations: [augmentationFrom("sp2-draft-s1")] })).toBe("custom.p2");
  });

  it("poolSizeStats: 홀수/짝수/빈 목록", () => {
    expect(poolSizeStats([3, 1, 2])).toEqual({ min: 1, median: 2, max: 3 });
    expect(poolSizeStats([4, 1, 2, 10])).toEqual({ min: 1, median: 3, max: 10 });
    expect(poolSizeStats([])).toEqual({ min: null, median: null, max: null });
  });

  it("labeledQueriesNotCoveringPool은 라벨된 쿼리만, 자기 자신 후보는 제외", () => {
    expect(labeledQueriesNotCoveringPool(pool())).toEqual([]);
  });
});

function augmentationFrom(fromEvalSetVersion: string): NonNullable<EvalSet["augmentations"]>[number] {
  return {
    tool: "similar:eval-augment",
    fromEvalSetVersion,
    depth: 10,
    runs: [{ runId: "r", corpusParserVersion: "sp1-v1", candidatesAdded: 1 }],
    candidatesAdded: 1,
  };
}
