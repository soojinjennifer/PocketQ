import { compareCodeUnits } from "../cli/normalizeAihubItems.core";
import {
  isLabeledQuery,
  type EvalCandidate,
  type EvalQuery,
  type EvalSet,
  type EvalSetAugmentation,
} from "./evalSetSchema";
import type { RunFile } from "./runFileSchema";

/**
 * SP-2.2 후보 풀 보강(표준 IR 풀링, 순수 함수). 시각·난수 없이 입력만으로 결정된다(바이트 동일).
 *
 * - 쿼리마다 각 런의 그 queryId 결과 `ranked.slice(0, depth)`(위치 기준)를 모아 합집합을 후보에 더한다.
 *   쿼리 자기 자신(`selfSkipped`로 셈)과 이미 있는 후보는 더하지 않는다. 런에 쿼리가 없으면 그 런은 0개를 더한다.
 * - `candidates`가 없는(undefined) 쿼리는 풀이 정의되지 않은 쿼리로 보고 건너뛴다(`queriesWithoutPool`). `[]`는 보강한다.
 * - 새 후보는 `{ itemId, reason: "RETRIEVED_TOP_K" }`. 새 후보를 받은 쿼리만 candidates(기존 + 새)를 itemId 코드 유닛 순으로
 *   정렬한다 → 런 순서와 무관하게 같은 결과이고, 라벨링 페이지의 시드 셔플(`blindCandidateOrder`)로 새 후보가 결정적으로 섞인다.
 *   기존 candidate 항목·labels·labeler·labeledAt·split·notes·쿼리 순서는 바꾸지 않는다.
 * - 추가가 1개 이상일 때만 `evalSetVersion`을 새 버전으로 바꾸고 `augmentations`에 계보 한 건을 덧붙인다.
 *   추가가 0이면 `changed=false`이고 입력을 그대로 돌려준다(→ augment(augment(x)) == augment(x)).
 * - 보고에는 개수·queryId·runId만 담는다(문항 텍스트 없음).
 */
export const AUGMENT_REASON = "RETRIEVED_TOP_K" as const;
export const AUGMENT_DEPTH_MAX = 100;

export interface AugmentOptions {
  depth: number;
  /** 추가가 있을 때 쓸 새 evalSetVersion(입력 버전·계보와 달라야 한다 — CLI가 검사). */
  newEvalSetVersion: string;
}

export interface PoolSizeStats {
  min: number | null;
  /** 짝수 개면 가운데 두 값의 평균, 쿼리가 없으면 null. */
  median: number | null;
  max: number | null;
}

export interface QueryIdList {
  count: number;
  queryIds: string[];
}

export interface AugmentRunReport {
  runId: string;
  resultsInEvalSet: number;
  resultsNotInEvalSet: number;
  /** 풀이 정의된(candidates가 있는) 평가셋 쿼리 중 이 런에 결과가 없는 쿼리 수. */
  queriesMissingFromRun: number;
  /** 이 런이 기여한 새 후보 수(다른 런과 겹치는 후보도 센다). */
  candidatesAdded: number;
  /** 이 런만 기여한 새 후보 수. */
  uniqueAdded: number;
}

export interface AugmentReport {
  evalSetVersionIn: string;
  evalSetVersionOut: string;
  depth: number;
  changed: boolean;
  runs: AugmentRunReport[];
  totalAdded: number;
  queriesAugmented: number;
  queriesWithoutPool: number;
  selfSkipped: number;
  poolSize: { before: PoolSizeStats; after: PoolSizeStats };
  /** 보강 후 풀 크기 → 쿼리 수(크기 오름차순). */
  poolSizeDistributionAfter: Record<string, number>;
  labeledQueriesNotCoveringPool: { before: QueryIdList; after: QueryIdList };
  /** 보강 전에는 풀을 전부 덮었는데 보강 후 덮지 못하는 라벨된 쿼리. */
  labeledQueriesNoLongerCovering: QueryIdList;
}

export interface AugmentResult {
  changed: boolean;
  evalSet: EvalSet;
  report: AugmentReport;
}

function median(sorted: readonly number[]): number | null {
  if (sorted.length === 0) return null;
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle] ?? 0;
  if (sorted.length % 2 === 1) return upper;
  return ((sorted[middle - 1] ?? 0) + upper) / 2;
}

export function poolSizeStats(sizes: readonly number[]): PoolSizeStats {
  const sorted = [...sizes].sort((a, b) => a - b);
  return { min: sorted[0] ?? null, median: median(sorted), max: sorted[sorted.length - 1] ?? null };
}

function poolSizes(evalSet: EvalSet): number[] {
  return evalSet.queries.flatMap((query) => (query.candidates === undefined ? [] : [query.candidates.length]));
}

/** 라벨된 쿼리 중 후보(자기 자신 제외)에 라벨 없는 후보가 남은 queryId(정렬). validateEvalSet 경고와 같은 정의. */
export function labeledQueriesNotCoveringPool(evalSet: EvalSet): string[] {
  const result = new Set<string>();
  for (const query of evalSet.queries) {
    if (!isLabeledQuery(query) || query.candidates === undefined) continue;
    const labeled = new Set(query.labels.map((label) => label.itemId));
    if (query.candidates.some((candidate) => candidate.itemId !== query.itemId && !labeled.has(candidate.itemId))) {
      result.add(query.queryId);
    }
  }
  return [...result].sort(compareCodeUnits);
}

function idList(queryIds: readonly string[]): QueryIdList {
  return { count: queryIds.length, queryIds: [...queryIds] };
}

/**
 * 기본 새 버전 `<in>.p<N>`(N = 기존 보강 수 + 1). 입력이 이미 `.p<기존 보강 수>`로 끝나면 그 접미사를 바꾼다
 * (`sp2-draft-s1` → `sp2-draft-s1.p1` → `sp2-draft-s1.p2`).
 */
export function defaultAugmentedVersion(evalSet: Pick<EvalSet, "evalSetVersion" | "augmentations">): string {
  const count = evalSet.augmentations?.length ?? 0;
  const suffix = `.p${count}`;
  const base =
    count > 0 && evalSet.evalSetVersion.endsWith(suffix) && evalSet.evalSetVersion.length > suffix.length
      ? evalSet.evalSetVersion.slice(0, -suffix.length)
      : evalSet.evalSetVersion;
  return `${base}.p${count + 1}`;
}

export function augmentEvalSet(evalSet: EvalSet, runs: readonly RunFile[], options: AugmentOptions): AugmentResult {
  const sortedRuns = [...runs].sort((a, b) => compareCodeUnits(a.runId, b.runId));
  const evalQueryIds = new Set(evalSet.queries.map((query) => query.queryId));
  const resultsByRun = sortedRuns.map((run) => {
    const byQuery = new Map<string, string[]>();
    for (const result of run.results) {
      if (!byQuery.has(result.queryId)) byQuery.set(result.queryId, result.ranked.map((ranked) => ranked.itemId));
    }
    return byQuery;
  });
  const runReports: AugmentRunReport[] = sortedRuns.map((run, index) => {
    const byQuery = resultsByRun[index] ?? new Map<string, string[]>();
    const inSet = run.results.filter((result) => evalQueryIds.has(result.queryId)).length;
    return {
      runId: run.runId,
      resultsInEvalSet: inSet,
      resultsNotInEvalSet: run.results.length - inSet,
      queriesMissingFromRun: evalSet.queries.filter((query) => query.candidates !== undefined && !byQuery.has(query.queryId)).length,
      candidatesAdded: 0,
      uniqueAdded: 0,
    };
  });

  let totalAdded = 0;
  let queriesAugmented = 0;
  let queriesWithoutPool = 0;
  let selfSkipped = 0;
  const queries = evalSet.queries.map((query): EvalQuery => {
    if (query.candidates === undefined) {
      queriesWithoutPool += 1;
      return query;
    }
    const existing = new Set(query.candidates.map((candidate) => candidate.itemId));
    /** 새 itemId → 기여한 런 인덱스들. */
    const contributors = new Map<string, number[]>();
    resultsByRun.forEach((byQuery, runIndex) => {
      for (const itemId of (byQuery.get(query.queryId) ?? []).slice(0, options.depth)) {
        if (itemId === query.itemId) {
          selfSkipped += 1;
          continue;
        }
        if (existing.has(itemId)) continue;
        const list = contributors.get(itemId) ?? [];
        if (!list.includes(runIndex)) list.push(runIndex);
        contributors.set(itemId, list);
      }
    });
    if (contributors.size === 0) return query;
    for (const list of contributors.values()) {
      for (const runIndex of list) {
        const runReport = runReports[runIndex];
        if (runReport === undefined) continue;
        runReport.candidatesAdded += 1;
        if (list.length === 1) runReport.uniqueAdded += 1;
      }
    }
    totalAdded += contributors.size;
    queriesAugmented += 1;
    const added: EvalCandidate[] = [...contributors.keys()].map((itemId) => ({ itemId, reason: AUGMENT_REASON }));
    const candidates = [...query.candidates, ...added].sort((a, b) => compareCodeUnits(a.itemId, b.itemId));
    return { ...query, candidates };
  });

  const changed = totalAdded > 0;
  let output: EvalSet = evalSet;
  if (changed) {
    const augmentation: EvalSetAugmentation = {
      tool: "similar:eval-augment",
      fromEvalSetVersion: evalSet.evalSetVersion,
      depth: options.depth,
      runs: sortedRuns.map((run, index) => ({
        runId: run.runId,
        corpusParserVersion: run.corpusParserVersion,
        candidatesAdded: runReports[index]?.candidatesAdded ?? 0,
      })),
      candidatesAdded: totalAdded,
    };
    output = {
      schemaVersion: evalSet.schemaVersion,
      evalSetVersion: options.newEvalSetVersion,
      dataset: evalSet.dataset,
      corpusParserVersion: evalSet.corpusParserVersion,
      generator: evalSet.generator,
      augmentations: [...(evalSet.augmentations ?? []), augmentation],
      queries,
    };
  }

  const before = labeledQueriesNotCoveringPool(evalSet);
  const after = labeledQueriesNotCoveringPool(output);
  const beforeSet = new Set(before);
  const sizesAfter = poolSizes(output);
  const distribution = new Map<number, number>();
  for (const size of sizesAfter) distribution.set(size, (distribution.get(size) ?? 0) + 1);
  const poolSizeDistributionAfter: Record<string, number> = {};
  for (const size of [...distribution.keys()].sort((a, b) => a - b)) poolSizeDistributionAfter[String(size)] = distribution.get(size) ?? 0;

  return {
    changed,
    evalSet: output,
    report: {
      evalSetVersionIn: evalSet.evalSetVersion,
      evalSetVersionOut: output.evalSetVersion,
      depth: options.depth,
      changed,
      runs: runReports,
      totalAdded,
      queriesAugmented,
      queriesWithoutPool,
      selfSkipped,
      poolSize: { before: poolSizeStats(poolSizes(evalSet)), after: poolSizeStats(sizesAfter) },
      poolSizeDistributionAfter,
      labeledQueriesNotCoveringPool: { before: idList(before), after: idList(after) },
      labeledQueriesNoLongerCovering: idList(after.filter((queryId) => !beforeSet.has(queryId))),
    },
  };
}
