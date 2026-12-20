import { describe, expect, it } from "vitest";
import {
  EVAL_FIXTURE_GOLD,
  EVAL_FIXTURE_RUN,
  loadFixtureCorpus,
  readFixtureJson,
} from "../../../test-support/syntheticNormalizedItem";
import { evalSetSchema, type EvalSet } from "./evalSetSchema";
import { runFileSchema, type RunFile } from "./runFileSchema";
import { scoreReportSchema, scoreRun } from "./scoreRun";

const corpus = loadFixtureCorpus();
const gold = (): EvalSet => evalSetSchema.parse(readFixtureJson(EVAL_FIXTURE_GOLD));
const run = (): RunFile => runFileSchema.parse(readFixtureJson(EVAL_FIXTURE_RUN));

const NDCG5_Q1 = 2.3927893 / 5.3927893;
const NDCG10_Q1 = 3.4614109 / 5.3927893;
const round6 = (value: number): number => Math.round(value * 1e6) / 1e6;

describe("scoreRun — 손계산 fixture", () => {
  const report = scoreRun(gold(), run(), corpus);

  it("리포트 스키마를 통과하고 텍스트/경로가 없다", () => {
    expect(scoreReportSchema.parse(report)).toEqual(report);
    expect(JSON.stringify(report)).not.toContain("합성");
    expect(report.config.status).toBe("SCORED");
    expect(report.reportVersion).toBe("sp2-score-v2");
    expect(report.config.unjudgedDenominator).toBe("returned-top-k");
  });

  it("SP-2.2 unjudged 손계산: q1 top5 [0006✗,0002,0004,0005,0007✗] = 0.4, top10(6개) = 2/6, q3(런 없음) null", () => {
    const byId = new Map(report.perQuery.map((score) => [score.queryId, score]));
    expect(byId.get("q1")?.unjudgedAt5).toBe(0.4);
    expect(byId.get("q1")?.unjudgedAt10).toBeCloseTo(2 / 6, 12);
    expect(byId.get("q4")).toMatchObject({ unjudgedAt5: 0, unjudgedAt10: 0 });
    // overall: (0.4 + 0.5 + 0 + 1) / 4 = 0.475, (1/3 + 0.5 + 0 + 1) / 4 = 0.458333
    expect(report.overall.unjudgedAt5).toEqual({ mean: 0.475, n: 4 });
    expect(report.overall.unjudgedAt10).toEqual({ mean: 0.458333, n: 4 });
  });

  it("개수: 미라벨 무시, labeler 없는 라벨, 런 누락/초과", () => {
    expect(report.counts).toEqual({
      evalQueries: 6,
      labeledQueries: 5,
      unlabeledQueriesIgnored: 1,
      labelsWithoutLabeler: 1,
      runResults: 6,
      runQueriesNotInEvalSet: 1,
      labeledQueriesMissingFromRun: 1,
      queriesWithoutRel2: 2,
      selfInResults: 0,
    });
    expect(report.perQuery.map((score) => score.queryId)).toEqual(["q1", "q2", "q3", "q4", "q6"]);
  });

  it("쿼리별 값", () => {
    const byId = new Map(report.perQuery.map((score) => [score.queryId, score]));
    const q1 = byId.get("q1");
    expect(q1).toMatchObject({ recallAt5: 0.5, recallAt10: 1, rrAt10: 0.5, hitAt5Rel1: 1, top1StandardMatch: 0, top1AreaMatch: 0 });
    expect(q1?.ndcgAt5).toBeCloseTo(0.443702, 6);
    expect(q1?.ndcgAt10).toBeCloseTo(0.641859, 6);
    expect(byId.get("q2")).toEqual({
      queryId: "q2",
      itemId: "SYN_EVAL_0009",
      recallAt5: null,
      recallAt10: null,
      ndcgAt5: 0,
      ndcgAt10: 0,
      rrAt10: null,
      top1StandardMatch: 0,
      top1AreaMatch: 0,
      hitAt5Rel1: 0,
      unjudgedAt5: 0.5,
      unjudgedAt10: 0.5,
    });
    expect(byId.get("q3")).toEqual({
      queryId: "q3",
      itemId: "SYN_EVAL_0006",
      recallAt5: 0,
      recallAt10: 0,
      ndcgAt5: 0,
      ndcgAt10: 0,
      rrAt10: 0,
      top1StandardMatch: 0,
      top1AreaMatch: 0,
      hitAt5Rel1: 0,
      unjudgedAt5: null,
      unjudgedAt10: null,
    });
    // top-1 코드 일치(q4), 영역만 일치(q6), 불일치(q1/q2)
    expect(byId.get("q4")).toMatchObject({ recallAt5: 1, ndcgAt5: 1, ndcgAt10: 1, rrAt10: 1, top1StandardMatch: 1, top1AreaMatch: 1 });
    expect(byId.get("q6")).toEqual({
      queryId: "q6",
      itemId: "SYN_EVAL_0003",
      recallAt5: null,
      recallAt10: null,
      ndcgAt5: null,
      ndcgAt10: null,
      rrAt10: null,
      top1StandardMatch: 0,
      top1AreaMatch: 1,
      hitAt5Rel1: null,
      unjudgedAt5: 1,
      unjudgedAt10: 1,
    });
  });

  it("집계 평균(정확값)", () => {
    expect(report.overall).toEqual({
      queries: 5,
      recallAt5: { mean: 0.5, n: 3 },
      recallAt10: { mean: 0.666667, n: 3 },
      ndcgAt5: { mean: round6((NDCG5_Q1 + 0 + 0 + 1) / 4), n: 4 },
      ndcgAt10: { mean: round6((NDCG10_Q1 + 0 + 0 + 1) / 4), n: 4 },
      mrrAt10: { mean: 0.5, n: 3 },
      top1StandardMatch: { mean: 0.2, n: 5 },
      top1AreaMatch: { mean: 0.4, n: 5 },
      hitAt5Rel1: { mean: 0.5, n: 4 },
      unjudgedAt5: { mean: 0.475, n: 4 },
      unjudgedAt10: { mean: 0.458333, n: 4 },
    });
    expect(report.overall.ndcgAt5.mean).toBe(0.360925); // (0.4437016 + 0 + 0 + 1) / 4 = 0.3609254
  });

  it("슬라이스 키(코드 유닛 정렬, split은 있는 쿼리만)", () => {
    expect(Object.keys(report.slices.grade)).toEqual(["고등학교 1학년", "중학교 1학년"]);
    expect(Object.keys(report.slices.problemType)).toEqual(["객관식", "주관식"]);
    expect(Object.keys(report.slices.difficulty)).toEqual(["중", "하"]);
    expect(Object.keys(report.slices.split)).toEqual(["dev", "test"]);
    expect(report.slices.grade["고등학교 1학년"]?.queries).toBe(2);
    expect(report.slices.split.test?.recallAt5).toEqual({ mean: 1, n: 1 });
    expect(report.slices.split.dev?.unjudgedAt5).toEqual({ mean: 0.4, n: 1 });
    expect(report.slices.split.dev?.unjudgedAt10).toEqual({ mean: 0.333333, n: 1 });
    expect(report.slices.split.test?.unjudgedAt5).toEqual({ mean: 0, n: 1 });
    expect(report.slices.split.test?.unjudgedAt10).toEqual({ mean: 0, n: 1 });
  });

  it("오검색표: rel-2가 있는데 top-5에 없는 쿼리만", () => {
    expect(report.misRetrievals).toEqual([
      { queryId: "q3", itemId: "SYN_EVAL_0006", queryCodes2022: ["9수02-01"], rel2Count: 1, firstRel2Rank: null, top5: [] },
    ]);
  });
});

describe("scoreRun — 경계", () => {
  it("rel-2가 6위에만 있으면 오검색표에 top5(라벨 0/null, 코드, 일치 여부)와 firstRel2Rank 6", () => {
    const evalSet: EvalSet = {
      ...gold(),
      queries: [
        {
          queryId: "qm",
          itemId: "SYN_EVAL_0001",
          labeler: "synthetic-labeler",
          labeledAt: "2026-12-17",
          labels: [
            { itemId: "SYN_EVAL_0002", relevance: 2 },
            { itemId: "SYN_EVAL_0006", relevance: 0 },
          ],
        },
      ],
    };
    const ranked = ["SYN_EVAL_0006", "SYN_EVAL_0004", "SYN_EVAL_0009", "SYN_EVAL_0008", "SYN_EVAL_0001", "SYN_EVAL_0002"];
    const report = scoreRun(evalSet, { ...run(), results: [{ queryId: "qm", ranked: ranked.map((itemId) => ({ itemId })) }] }, corpus);
    expect(report.counts.selfInResults).toBe(1);
    expect(report.misRetrievals).toHaveLength(1);
    const entry = report.misRetrievals[0];
    expect(entry?.firstRel2Rank).toBe(6);
    expect(entry?.top5).toEqual([
      { rank: 1, itemId: "SYN_EVAL_0006", label: 0, codes2022: ["9수02-01"], sameCode: false, sameArea: false },
      { rank: 2, itemId: "SYN_EVAL_0004", label: null, codes2022: ["9수01-02"], sameCode: false, sameArea: true },
      { rank: 3, itemId: "SYN_EVAL_0009", label: null, codes2022: ["10공수1-01-01"], sameCode: false, sameArea: false },
      { rank: 4, itemId: "SYN_EVAL_0008", label: null, codes2022: ["9수01-01", "9수01-02"], sameCode: true, sameArea: true },
      { rank: 5, itemId: "SYN_EVAL_0001", label: null, codes2022: ["9수01-01"], sameCode: true, sameArea: true },
    ]);
    expect(report.perQuery[0]?.recallAt10).toBe(1);
  });

  it("라벨된 쿼리가 0개면 NOT_VERIFIED_NO_LABELS, 평균 null, n=0", () => {
    const evalSet: EvalSet = {
      ...gold(),
      queries: gold().queries.map((query) => ({ ...query, labeler: null, labeledAt: null, labels: [] })),
    };
    const report = scoreRun(evalSet, run(), corpus);
    expect(report.config.status).toBe("NOT_VERIFIED_NO_LABELS");
    expect(report.overall.queries).toBe(0);
    expect(Object.entries(report.overall).filter(([key]) => key !== "queries")).toEqual(
      expect.arrayContaining([["recallAt5", { mean: null, n: 0 }]]),
    );
    for (const [key, value] of Object.entries(report.overall)) {
      if (key !== "queries") expect(value).toEqual({ mean: null, n: 0 });
    }
    expect(report.perQuery).toEqual([]);
    expect(report.misRetrievals).toEqual([]);
    expect(report.slices).toEqual({ grade: {}, problemType: {}, difficulty: {}, split: {} });
  });

  it("쿼리에 2022 코드가 없으면 top1 지표에서 제외", () => {
    const evalSet: EvalSet = {
      ...gold(),
      queries: [
        {
          queryId: "qn",
          itemId: "SYN_EVAL_0014",
          labeler: "synthetic-labeler",
          labeledAt: "2026-12-17",
          labels: [{ itemId: "SYN_EVAL_0010", relevance: 1 }],
        },
      ],
    };
    const report = scoreRun(evalSet, { ...run(), results: [{ queryId: "qn", ranked: [{ itemId: "SYN_EVAL_0010" }] }] }, corpus);
    expect(report.perQuery[0]).toMatchObject({ top1StandardMatch: null, top1AreaMatch: null, hitAt5Rel1: 1 });
  });
});
