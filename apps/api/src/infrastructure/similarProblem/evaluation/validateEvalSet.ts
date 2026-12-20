import { compareCodeUnits } from "../cli/normalizeAihubItems.core";
import { QUALITY_FLAGS, type QualityFlag } from "../normalizedItemSchema";
import { areaKeys2022, corpusParserVersion, gradeKey, type Corpus } from "./corpus";
import { isLabeledQuery, isValidRelevance, type EvalSet } from "./evalSetSchema";

/**
 * SP-2 평가셋 검증기(순수 함수). 오류가 하나라도 있으면 `ok=false`(CLI 종료 코드 3).
 * 보고에는 queryId/itemId/코드만 담고 문항 텍스트는 담지 않는다.
 */
export const EVAL_SET_ERROR_CODES = [
  "EMPTY_CORPUS",
  "PARSER_VERSION_MISMATCH",
  "DUPLICATE_QUERY_ID",
  "UNKNOWN_QUERY_ITEM",
  "UNKNOWN_LABEL_ITEM",
  "UNKNOWN_CANDIDATE_ITEM",
  "SELF_LABEL",
  "SELF_CANDIDATE",
  "DUPLICATE_LABEL",
  "DUPLICATE_CANDIDATE",
  "INVALID_RELEVANCE",
  "INVALID_AUGMENTATION_LINEAGE",
] as const;
export type EvalSetErrorCode = (typeof EVAL_SET_ERROR_CODES)[number];

export const EVAL_SET_WARNING_CODES = [
  "DUPLICATE_QUERY_ITEM",
  "LABELS_WITHOUT_LABELER",
  "LABELER_WITHOUT_LABELED_AT",
  "LABEL_OUTSIDE_CANDIDATES",
  "LABELS_DO_NOT_COVER_POOL",
] as const;
export type EvalSetWarningCode = (typeof EVAL_SET_WARNING_CODES)[number];

export interface EvalSetIssue<C extends string> {
  code: C;
  queryId: string | null;
  itemId: string | null;
}

export interface FlaggedQueries {
  count: number;
  queryIds: string[];
}

export interface EvalSetValidationReport {
  ok: boolean;
  evalSetVersion: string;
  errors: EvalSetIssue<EvalSetErrorCode>[];
  warnings: EvalSetIssue<EvalSetWarningCode>[];
  counts: {
    queries: number;
    labeledQueries: number;
    unlabeledQueries: number;
    labels: number;
    labelsOutsideCandidates: number;
  };
  /** 라벨된 쿼리 중 relevance 2 라벨이 하나도 없는 queryId(정렬). */
  labeledQueriesWithoutRel2: string[];
  /**
   * SP-2.2: 라벨된 쿼리 중 후보 풀(자기 자신 제외)에 라벨 없는 후보가 하나 이상 남은 queryId(정렬).
   * 풀링 보강 직후의 정상 상태이며 경고 `LABELS_DO_NOT_COVER_POOL`과 같은 집합이다(counts에는 넣지 않는다).
   */
  labeledQueriesNotCoveringPool: string[];
  /** 코퍼스에 있는 쿼리 문항 기준 분포. areaKey는 쿼리 문항의 고유 areaKey마다 1. */
  distribution: {
    grade: Record<string, number>;
    difficulty: Record<string, number>;
    problemType: Record<string, number>;
    areaKey: Record<string, number>;
  };
  /** SP-1 품질 플래그별 쿼리 수와 queryId(QUALITY_FLAGS 순서, 0건 포함). */
  flaggedQueries: Record<QualityFlag, FlaggedQueries>;
}

function issueOrder<C extends string>(a: EvalSetIssue<C>, b: EvalSetIssue<C>): number {
  return (
    compareCodeUnits(a.queryId ?? "", b.queryId ?? "") ||
    compareCodeUnits(a.code, b.code) ||
    compareCodeUnits(a.itemId ?? "", b.itemId ?? "")
  );
}

function increment(counts: Map<string, number>, key: string): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

export function sortedCountRecord(counts: ReadonlyMap<string, number>): Record<string, number> {
  const result: Record<string, number> = {};
  for (const key of [...counts.keys()].sort(compareCodeUnits)) {
    result[key] = counts.get(key) ?? 0;
  }
  return result;
}

export function validateEvalSet(evalSet: EvalSet, corpus: Corpus): EvalSetValidationReport {
  const errors: EvalSetIssue<EvalSetErrorCode>[] = [];
  const warnings: EvalSetIssue<EvalSetWarningCode>[] = [];
  const error = (code: EvalSetErrorCode, queryId: string | null, itemId: string | null): void => {
    errors.push({ code, queryId, itemId });
  };
  const warn = (code: EvalSetWarningCode, queryId: string | null, itemId: string | null): void => {
    warnings.push({ code, queryId, itemId });
  };

  if (corpus.items.length === 0) {
    error("EMPTY_CORPUS", null, null);
  }
  const parserVersion = corpusParserVersion(corpus);
  if (parserVersion !== null && parserVersion !== evalSet.corpusParserVersion) {
    error("PARSER_VERSION_MISMATCH", null, null);
  }

  const lineageSeen = new Set<string>();
  for (const augmentation of evalSet.augmentations ?? []) {
    const from = augmentation.fromEvalSetVersion;
    if (from === evalSet.evalSetVersion || lineageSeen.has(from)) error("INVALID_AUGMENTATION_LINEAGE", null, null);
    lineageSeen.add(from);
  }

  const seenQueryIds = new Set<string>();
  const seenQueryItems = new Set<string>();
  let labeledQueries = 0;
  let labels = 0;
  let labelsOutsideCandidates = 0;
  const withoutRel2: string[] = [];
  const notCoveringPool: string[] = [];
  const grade = new Map<string, number>();
  const difficulty = new Map<string, number>();
  const problemType = new Map<string, number>();
  const areaKey = new Map<string, number>();
  const flagged = new Map<QualityFlag, string[]>(QUALITY_FLAGS.map((flag) => [flag, []]));

  for (const query of evalSet.queries) {
    const { queryId, itemId } = query;
    if (seenQueryIds.has(queryId)) {
      error("DUPLICATE_QUERY_ID", queryId, null);
    }
    seenQueryIds.add(queryId);
    if (seenQueryItems.has(itemId)) {
      warn("DUPLICATE_QUERY_ITEM", queryId, itemId);
    }
    seenQueryItems.add(itemId);

    const item = corpus.byId.get(itemId);
    if (item === undefined) {
      error("UNKNOWN_QUERY_ITEM", queryId, itemId);
    } else {
      increment(grade, gradeKey(item));
      increment(difficulty, item.difficulty ?? "UNKNOWN");
      increment(problemType, item.problemType ?? "UNKNOWN");
      for (const key of areaKeys2022(item)) increment(areaKey, key);
      for (const flag of item.qualityFlags) flagged.get(flag)?.push(queryId);
    }

    const candidateIds = new Set<string>();
    for (const candidate of query.candidates ?? []) {
      if (candidate.itemId === itemId) error("SELF_CANDIDATE", queryId, candidate.itemId);
      if (!corpus.byId.has(candidate.itemId)) error("UNKNOWN_CANDIDATE_ITEM", queryId, candidate.itemId);
      if (candidateIds.has(candidate.itemId)) error("DUPLICATE_CANDIDATE", queryId, candidate.itemId);
      candidateIds.add(candidate.itemId);
    }

    const labelIds = new Set<string>();
    for (const label of query.labels) {
      labels += 1;
      if (label.itemId === itemId) error("SELF_LABEL", queryId, label.itemId);
      if (!corpus.byId.has(label.itemId)) error("UNKNOWN_LABEL_ITEM", queryId, label.itemId);
      if (labelIds.has(label.itemId)) error("DUPLICATE_LABEL", queryId, label.itemId);
      labelIds.add(label.itemId);
      if (!isValidRelevance(label.relevance)) error("INVALID_RELEVANCE", queryId, label.itemId);
      if (query.candidates !== undefined && !candidateIds.has(label.itemId)) {
        labelsOutsideCandidates += 1;
        warn("LABEL_OUTSIDE_CANDIDATES", queryId, label.itemId);
      }
    }

    if (query.labels.length > 0 && query.labeler === null) warn("LABELS_WITHOUT_LABELER", queryId, null);
    if (query.labeler !== null && query.labeledAt === null) warn("LABELER_WITHOUT_LABELED_AT", queryId, null);

    if (isLabeledQuery(query)) {
      labeledQueries += 1;
      if (!query.labels.some((label) => label.relevance === 2)) withoutRel2.push(queryId);
      if (query.candidates !== undefined && query.candidates.some((c) => c.itemId !== itemId && !labelIds.has(c.itemId))) {
        notCoveringPool.push(queryId);
        warn("LABELS_DO_NOT_COVER_POOL", queryId, null);
      }
    }
  }

  const flaggedQueries = {} as Record<QualityFlag, FlaggedQueries>;
  for (const flag of QUALITY_FLAGS) {
    const queryIds = [...new Set(flagged.get(flag) ?? [])].sort(compareCodeUnits);
    flaggedQueries[flag] = { count: queryIds.length, queryIds };
  }

  errors.sort(issueOrder);
  warnings.sort(issueOrder);
  return {
    ok: errors.length === 0,
    evalSetVersion: evalSet.evalSetVersion,
    errors,
    warnings,
    counts: {
      queries: evalSet.queries.length,
      labeledQueries,
      unlabeledQueries: evalSet.queries.length - labeledQueries,
      labels,
      labelsOutsideCandidates,
    },
    labeledQueriesWithoutRel2: [...new Set(withoutRel2)].sort(compareCodeUnits),
    labeledQueriesNotCoveringPool: [...new Set(notCoveringPool)].sort(compareCodeUnits),
    distribution: {
      grade: sortedCountRecord(grade),
      difficulty: sortedCountRecord(difficulty),
      problemType: sortedCountRecord(problemType),
      areaKey: sortedCountRecord(areaKey),
    },
    flaggedQueries,
  };
}
