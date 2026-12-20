import { z } from "zod";
import { compareCodeUnits } from "../cli/normalizeAihubItems.core";
import { AIHUB_DATASET_ID, type NormalizedItem } from "../normalizedItemSchema";
import { areaKeys2022, codes2022, gradeKey, sharesAny, type Corpus } from "./corpus";
import { isLabeledQuery, type EvalQuery, type EvalSet } from "./evalSetSchema";
import {
  HIT_CUTOFF,
  MRR_CUTOFF,
  hitAtKRel1,
  ndcgAtK,
  recallAtK,
  reciprocalRankAtK,
  relevanceOf,
  roundedMean,
  top1KeyMatch,
  unjudgedAtK,
  type QueryJudgments,
} from "./metrics";
import type { RunFile } from "./runFileSchema";

/**
 * SP-2 채점기. 검증된 평가셋 + 검증된 런 파일 + 코퍼스 → 점수 리포트.
 * 리포트에는 itemId/queryId/성취기준 코드/개수/지표만 담는다(문항 텍스트, 시각, 경로, 소요 시간 없음).
 * 지표 정의는 `metrics.ts` 참조.
 */
export const SCORE_REPORT_VERSION = "sp2-score-v2";

const metricValueSchema = z.strictObject({ mean: z.number().nullable(), n: z.number().int() });
export const metricBlockSchema = z.strictObject({
  queries: z.number().int(),
  recallAt5: metricValueSchema,
  recallAt10: metricValueSchema,
  ndcgAt5: metricValueSchema,
  ndcgAt10: metricValueSchema,
  mrrAt10: metricValueSchema,
  top1StandardMatch: metricValueSchema,
  top1AreaMatch: metricValueSchema,
  hitAt5Rel1: metricValueSchema,
  unjudgedAt5: metricValueSchema,
  unjudgedAt10: metricValueSchema,
});
const nullableMetric = z.number().nullable();

export const scoreReportSchema = z.strictObject({
  reportVersion: z.literal(SCORE_REPORT_VERSION),
  runId: z.string(),
  runDescription: z.string(),
  evalSetVersion: z.string(),
  dataset: z.literal(AIHUB_DATASET_ID),
  corpusParserVersion: z.string(),
  config: z.strictObject({
    ks: z.tuple([z.literal(5), z.literal(10)]),
    mrrCutoff: z.literal(10),
    gain: z.literal("2^rel-1"),
    discount: z.literal("1/log2(rank+1)"),
    unlabeledRelevance: z.literal(0),
    emptyRel2Policy: z.literal("excluded"),
    unjudgedDenominator: z.literal("returned-top-k"),
    status: z.enum(["SCORED", "NOT_VERIFIED_NO_LABELS"]),
  }),
  counts: z.strictObject({
    evalQueries: z.number().int(),
    labeledQueries: z.number().int(),
    unlabeledQueriesIgnored: z.number().int(),
    labelsWithoutLabeler: z.number().int(),
    runResults: z.number().int(),
    runQueriesNotInEvalSet: z.number().int(),
    labeledQueriesMissingFromRun: z.number().int(),
    queriesWithoutRel2: z.number().int(),
    selfInResults: z.number().int(),
  }),
  overall: metricBlockSchema,
  slices: z.strictObject({
    grade: z.record(z.string(), metricBlockSchema),
    problemType: z.record(z.string(), metricBlockSchema),
    difficulty: z.record(z.string(), metricBlockSchema),
    split: z.record(z.string(), metricBlockSchema),
  }),
  misRetrievals: z.array(
    z.strictObject({
      queryId: z.string(),
      itemId: z.string(),
      queryCodes2022: z.array(z.string()),
      rel2Count: z.number().int(),
      firstRel2Rank: z.number().int().nullable(),
      top5: z.array(
        z.strictObject({
          rank: z.number().int(),
          itemId: z.string(),
          label: z.union([z.literal(0), z.literal(1), z.literal(2)]).nullable(),
          codes2022: z.array(z.string()),
          sameCode: z.boolean(),
          sameArea: z.boolean(),
        }),
      ),
    }),
  ),
  perQuery: z.array(
    z.strictObject({
      queryId: z.string(),
      itemId: z.string(),
      recallAt5: nullableMetric,
      recallAt10: nullableMetric,
      ndcgAt5: nullableMetric,
      ndcgAt10: nullableMetric,
      rrAt10: nullableMetric,
      top1StandardMatch: nullableMetric,
      top1AreaMatch: nullableMetric,
      hitAt5Rel1: nullableMetric,
      unjudgedAt5: nullableMetric,
      unjudgedAt10: nullableMetric,
    }),
  ),
});
export type ScoreReport = z.infer<typeof scoreReportSchema>;
export type MetricBlock = z.infer<typeof metricBlockSchema>;
export type PerQueryScore = ScoreReport["perQuery"][number];
type MisRetrieval = ScoreReport["misRetrievals"][number];

type MetricName = Exclude<keyof PerQueryScore, "queryId" | "itemId">;
const METRIC_NAMES: readonly MetricName[] = [
  "recallAt5",
  "recallAt10",
  "ndcgAt5",
  "ndcgAt10",
  "rrAt10",
  "top1StandardMatch",
  "top1AreaMatch",
  "hitAt5Rel1",
  "unjudgedAt5",
  "unjudgedAt10",
];
const BLOCK_KEY: Record<MetricName, Exclude<keyof MetricBlock, "queries">> = {
  recallAt5: "recallAt5",
  recallAt10: "recallAt10",
  ndcgAt5: "ndcgAt5",
  ndcgAt10: "ndcgAt10",
  rrAt10: "mrrAt10",
  top1StandardMatch: "top1StandardMatch",
  top1AreaMatch: "top1AreaMatch",
  hitAt5Rel1: "hitAt5Rel1",
  unjudgedAt5: "unjudgedAt5",
  unjudgedAt10: "unjudgedAt10",
};

export function aggregateBlock(scores: readonly PerQueryScore[]): MetricBlock {
  const block = { queries: scores.length } as MetricBlock;
  for (const name of METRIC_NAMES) {
    const values: number[] = [];
    for (const score of scores) {
      const value = score[name];
      if (value !== null) values.push(value);
    }
    block[BLOCK_KEY[name]] = { mean: roundedMean(values), n: values.length };
  }
  return block;
}

function requireItem(corpus: Corpus, itemId: string): NormalizedItem {
  const item = corpus.byId.get(itemId);
  if (item === undefined) {
    throw new Error(`코퍼스에 없는 itemId: ${itemId} (채점 전에 평가셋/런을 검증해야 합니다)`);
  }
  return item;
}

function toLabel(value: number | undefined): 0 | 1 | 2 | null {
  return value === 0 || value === 1 || value === 2 ? value : null;
}

function sliceBlocks(
  entries: readonly { key: string; score: PerQueryScore }[],
): Record<string, MetricBlock> {
  const groups = new Map<string, PerQueryScore[]>();
  for (const { key, score } of entries) {
    const list = groups.get(key) ?? [];
    list.push(score);
    groups.set(key, list);
  }
  const result: Record<string, MetricBlock> = {};
  for (const key of [...groups.keys()].sort(compareCodeUnits)) {
    result[key] = aggregateBlock(groups.get(key) ?? []);
  }
  return result;
}

/** 평가셋과 런은 미리 검증(validateEvalSet / validateRunFile)되어 있어야 한다. */
export function scoreRun(evalSet: EvalSet, run: RunFile, corpus: Corpus): ScoreReport {
  const evalQueryIds = new Set(evalSet.queries.map((query) => query.queryId));
  const resultsByQuery = new Map<string, string[]>();
  for (const result of run.results) {
    if (!resultsByQuery.has(result.queryId)) {
      resultsByQuery.set(
        result.queryId,
        result.ranked.map((ranked) => ranked.itemId),
      );
    }
  }

  const labeled: EvalQuery[] = evalSet.queries
    .filter(isLabeledQuery)
    .sort((a, b) => compareCodeUnits(a.queryId, b.queryId));

  let selfInResults = 0;
  for (const query of evalSet.queries) {
    if ((resultsByQuery.get(query.queryId) ?? []).includes(query.itemId)) selfInResults += 1;
  }

  const perQuery: PerQueryScore[] = [];
  const misRetrievals: MisRetrieval[] = [];
  const sliceEntries = {
    grade: [] as { key: string; score: PerQueryScore }[],
    problemType: [] as { key: string; score: PerQueryScore }[],
    difficulty: [] as { key: string; score: PerQueryScore }[],
    split: [] as { key: string; score: PerQueryScore }[],
  };
  let labeledQueriesMissingFromRun = 0;
  let queriesWithoutRel2 = 0;

  for (const query of labeled) {
    const queryItem = requireItem(corpus, query.itemId);
    const ranked = resultsByQuery.get(query.queryId);
    if (ranked === undefined) labeledQueriesMissingFromRun += 1;
    const rankedIds = ranked ?? [];
    const judgments: QueryJudgments = {
      queryItemId: query.itemId,
      labels: new Map(query.labels.map((label) => [label.itemId, label.relevance] as const)),
    };
    const queryCodes = codes2022(queryItem);
    const queryAreas = areaKeys2022(queryItem);
    const firstId = rankedIds[0];
    const firstItem = firstId === undefined ? null : requireItem(corpus, firstId);

    const score: PerQueryScore = {
      queryId: query.queryId,
      itemId: query.itemId,
      recallAt5: recallAtK(rankedIds, judgments, 5),
      recallAt10: recallAtK(rankedIds, judgments, 10),
      ndcgAt5: ndcgAtK(rankedIds, judgments, 5),
      ndcgAt10: ndcgAtK(rankedIds, judgments, 10),
      rrAt10: reciprocalRankAtK(rankedIds, judgments, MRR_CUTOFF),
      top1StandardMatch: top1KeyMatch(
        queryCodes,
        firstItem === null ? null : { itemId: firstItem.itemId, keys: codes2022(firstItem) },
        query.itemId,
      ),
      top1AreaMatch: top1KeyMatch(
        queryAreas,
        firstItem === null ? null : { itemId: firstItem.itemId, keys: areaKeys2022(firstItem) },
        query.itemId,
      ),
      hitAt5Rel1: hitAtKRel1(rankedIds, judgments, HIT_CUTOFF),
      unjudgedAt5: unjudgedAtK(rankedIds, judgments, 5),
      unjudgedAt10: unjudgedAtK(rankedIds, judgments, 10),
    };
    perQuery.push(score);
    sliceEntries.grade.push({ key: gradeKey(queryItem), score });
    sliceEntries.problemType.push({ key: queryItem.problemType ?? "UNKNOWN", score });
    sliceEntries.difficulty.push({ key: queryItem.difficulty ?? "UNKNOWN", score });
    if (query.split !== undefined) sliceEntries.split.push({ key: query.split, score });

    const rel2 = query.labels.filter((label) => label.relevance === 2 && label.itemId !== query.itemId).length;
    if (rel2 === 0) {
      queriesWithoutRel2 += 1;
      continue;
    }
    const top5 = rankedIds.slice(0, 5);
    if (top5.some((itemId) => relevanceOf(itemId, judgments) === 2)) continue;
    const firstRel2Index = rankedIds.findIndex((itemId) => relevanceOf(itemId, judgments) === 2);
    misRetrievals.push({
      queryId: query.queryId,
      itemId: query.itemId,
      queryCodes2022: queryCodes,
      rel2Count: rel2,
      firstRel2Rank: firstRel2Index === -1 ? null : firstRel2Index + 1,
      top5: top5.map((itemId, index) => {
        const item = requireItem(corpus, itemId);
        return {
          rank: index + 1,
          itemId,
          label: itemId === query.itemId ? null : toLabel(judgments.labels.get(itemId)),
          codes2022: codes2022(item),
          sameCode: sharesAny(queryCodes, codes2022(item)),
          sameArea: sharesAny(queryAreas, areaKeys2022(item)),
        };
      }),
    });
  }

  const labelsWithoutLabeler = evalSet.queries.filter((query) => query.labels.length > 0 && query.labeler === null).length;
  return {
    reportVersion: SCORE_REPORT_VERSION,
    runId: run.runId,
    runDescription: run.description,
    evalSetVersion: evalSet.evalSetVersion,
    dataset: AIHUB_DATASET_ID,
    corpusParserVersion: evalSet.corpusParserVersion,
    config: {
      ks: [5, 10],
      mrrCutoff: 10,
      gain: "2^rel-1",
      discount: "1/log2(rank+1)",
      unlabeledRelevance: 0,
      emptyRel2Policy: "excluded",
      unjudgedDenominator: "returned-top-k",
      status: labeled.length === 0 ? "NOT_VERIFIED_NO_LABELS" : "SCORED",
    },
    counts: {
      evalQueries: evalSet.queries.length,
      labeledQueries: labeled.length,
      unlabeledQueriesIgnored: evalSet.queries.length - labeled.length,
      labelsWithoutLabeler,
      runResults: run.results.length,
      runQueriesNotInEvalSet: run.results.filter((result) => !evalQueryIds.has(result.queryId)).length,
      labeledQueriesMissingFromRun,
      queriesWithoutRel2,
      selfInResults,
    },
    overall: aggregateBlock(perQuery),
    slices: {
      grade: sliceBlocks(sliceEntries.grade),
      problemType: sliceBlocks(sliceEntries.problemType),
      difficulty: sliceBlocks(sliceEntries.difficulty),
      split: sliceBlocks(sliceEntries.split),
    },
    misRetrievals,
    perQuery,
  };
}
