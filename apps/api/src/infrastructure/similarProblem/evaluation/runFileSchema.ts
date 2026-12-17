import { z } from "zod";
import { compareCodeUnits } from "../cli/normalizeAihubItems.core";
import { corpusParserVersion, type Corpus } from "./corpus";
import { RUN_ID_REGEX, type EvalSet } from "./evalSetSchema";

/**
 * SP-2 검색 런 파일(`sp2-run-v1`). 어떤 검색기(SP-3/SP-4 포함)든 이 형식으로 결과를 쓰고,
 * 채점기는 결과가 어떻게 만들어졌는지 모른다. 순위는 `ranked` 배열 순서(1부터)이며 score로 재정렬하지 않는다.
 */
export const RUN_FORMAT_VERSION = "sp2-run-v1";

export const rankedItemSchema = z.strictObject({
  itemId: z.string().min(1),
  score: z.number().finite().optional(),
});

export const runResultSchema = z.strictObject({
  queryId: z.string().min(1),
  ranked: z.array(rankedItemSchema),
});

export const runFileSchema = z.strictObject({
  runFormatVersion: z.literal(RUN_FORMAT_VERSION),
  runId: z.string().regex(RUN_ID_REGEX),
  description: z.string(),
  corpusParserVersion: z.string().min(1),
  params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  results: z.array(runResultSchema),
});

export type RankedItem = z.infer<typeof rankedItemSchema>;
export type RunResult = z.infer<typeof runResultSchema>;
export type RunFile = z.infer<typeof runFileSchema>;

export const RUN_ERROR_CODES = [
  "PARSER_VERSION_MISMATCH",
  "DUPLICATE_RESULT_QUERY",
  "DUPLICATE_RANKED_ITEM",
  "UNKNOWN_RESULT_ITEM",
] as const;
export type RunErrorCode = (typeof RUN_ERROR_CODES)[number];
export const RUN_WARNING_CODES = ["SELF_IN_RESULTS", "RESULT_QUERY_NOT_IN_EVAL_SET"] as const;
export type RunWarningCode = (typeof RUN_WARNING_CODES)[number];

export interface RunIssue<C extends string> {
  code: C;
  queryId: string | null;
  itemId: string | null;
}

export interface RunValidationReport {
  ok: boolean;
  errors: RunIssue<RunErrorCode>[];
  warnings: RunIssue<RunWarningCode>[];
  /** 평가셋에 없는 queryId의 결과 수(무시됨). */
  resultsNotInEvalSet: number;
  /** 평가셋 쿼리의 결과 중 쿼리 자기 자신이 들어 있는 결과 수(채점 시 rel 0으로 계산, 제거하지 않음). */
  selfInResults: number;
}

function issueOrder<C extends string>(a: RunIssue<C>, b: RunIssue<C>): number {
  return (
    compareCodeUnits(a.queryId ?? "", b.queryId ?? "") ||
    compareCodeUnits(a.code, b.code) ||
    compareCodeUnits(a.itemId ?? "", b.itemId ?? "")
  );
}

/**
 * 런 파일 검증. 오류(종료 코드 3): 코퍼스 parserVersion 불일치, 같은 queryId 결과 중복,
 * 한 결과 안의 itemId 중복, 코퍼스에 없는 itemId. 경고: 자기 자신 포함, 평가셋에 없는 queryId.
 */
export function validateRunFile(run: RunFile, corpus: Corpus, evalSet: EvalSet): RunValidationReport {
  const errors: RunIssue<RunErrorCode>[] = [];
  const warnings: RunIssue<RunWarningCode>[] = [];
  const parserVersion = corpusParserVersion(corpus);
  if (parserVersion !== null && parserVersion !== run.corpusParserVersion) {
    errors.push({ code: "PARSER_VERSION_MISMATCH", queryId: null, itemId: null });
  }
  const queryItemById = new Map(evalSet.queries.map((query) => [query.queryId, query.itemId] as const));
  const seenQueries = new Set<string>();
  let resultsNotInEvalSet = 0;
  let selfInResults = 0;

  for (const result of run.results) {
    if (seenQueries.has(result.queryId)) {
      errors.push({ code: "DUPLICATE_RESULT_QUERY", queryId: result.queryId, itemId: null });
    }
    seenQueries.add(result.queryId);
    const queryItemId = queryItemById.get(result.queryId);
    if (queryItemId === undefined) {
      resultsNotInEvalSet += 1;
      warnings.push({ code: "RESULT_QUERY_NOT_IN_EVAL_SET", queryId: result.queryId, itemId: null });
    }
    const seenItems = new Set<string>();
    let hasSelf = false;
    for (const ranked of result.ranked) {
      if (seenItems.has(ranked.itemId)) {
        errors.push({ code: "DUPLICATE_RANKED_ITEM", queryId: result.queryId, itemId: ranked.itemId });
      }
      seenItems.add(ranked.itemId);
      if (!corpus.byId.has(ranked.itemId)) {
        errors.push({ code: "UNKNOWN_RESULT_ITEM", queryId: result.queryId, itemId: ranked.itemId });
      }
      if (queryItemId !== undefined && ranked.itemId === queryItemId && !hasSelf) {
        hasSelf = true;
        selfInResults += 1;
        warnings.push({ code: "SELF_IN_RESULTS", queryId: result.queryId, itemId: ranked.itemId });
      }
    }
  }

  errors.sort(issueOrder);
  warnings.sort(issueOrder);
  return { ok: errors.length === 0, errors, warnings, resultsNotInEvalSet, selfInResults };
}
