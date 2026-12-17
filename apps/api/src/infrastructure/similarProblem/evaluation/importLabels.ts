import { compareCodeUnits } from "../cli/normalizeAihubItems.core";
import { isValidRelevance, type EvalLabel, type EvalQuery, type EvalSet, type Relevance } from "./evalSetSchema";
import type { LabelsFile } from "./labelsFileSchema";

/**
 * SP-2.1 라벨 가져오기(순수 함수). 브라우저 페이지가 내보낸 라벨 파일을 평가셋 초안에 반영한다.
 *
 * - 오류가 하나라도 있으면 아무것도 반영하지 않는다(`ok=false`, `evalSet=null`).
 * - 쿼리 분류(평가셋 순서):
 *   - untouched: 라벨 파일에 그 쿼리 항목이 없음 → 그대로 둔다.
 *   - partial: 항목이 있으나 후보 풀 전체가 아님(또는 후보 풀이 비어 있음) → 건너뛰고 보고한다
 *     (라벨 안 된 후보는 채점에서 0으로 계산되기 때문).
 *   - complete: 후보 풀(≥1) 전체에 relevance가 있음 → labels(itemId 정렬), labeler(trim),
 *     labeledAt(= exportedAt의 UTC 날짜 `YYYY-MM-DD`)을 설정한다.
 *     기존 라벨(labels ≥1 또는 labeler 있음)과 완전히 같으면 unchanged, 다르면 overwrite일 때만 통째로 교체하고
 *     아니면 conflict로 보고하고 그대로 둔다.
 * - split/notes/candidates/쿼리 순서/최상위 필드는 보존한다. 보고에는 queryId/itemId/코드/개수만 담는다.
 */
export const LABEL_IMPORT_ERROR_CODES = [
  "EVAL_SET_VERSION_MISMATCH",
  "UNKNOWN_QUERY_ID",
  "ITEM_NOT_IN_POOL",
  "DUPLICATE_ENTRY",
  "INVALID_RELEVANCE",
] as const;
export type LabelImportErrorCode = (typeof LABEL_IMPORT_ERROR_CODES)[number];

export interface LabelImportIssue {
  code: LabelImportErrorCode;
  queryId: string | null;
  itemId: string | null;
}

export interface LabelImportReport {
  imported: number;
  overwritten: number;
  unchanged: number;
  partial: number;
  untouched: number;
  conflict: number;
  partialQueryIds: string[];
  conflictQueryIds: string[];
  /** 이번에 반영된(imported) 쿼리의 라벨 기준 relevance 분포. */
  relevanceDistribution: Record<"0" | "1" | "2", number>;
}

export interface LabelImportResult {
  ok: boolean;
  errors: LabelImportIssue[];
  evalSet: EvalSet | null;
  report: LabelImportReport;
}

export interface ImportLabelsOptions {
  overwrite: boolean;
}

function emptyReport(): LabelImportReport {
  return {
    imported: 0,
    overwritten: 0,
    unchanged: 0,
    partial: 0,
    untouched: 0,
    conflict: 0,
    partialQueryIds: [],
    conflictQueryIds: [],
    relevanceDistribution: { "0": 0, "1": 0, "2": 0 },
  };
}

function issueOrder(a: LabelImportIssue, b: LabelImportIssue): number {
  return (
    compareCodeUnits(a.queryId ?? "", b.queryId ?? "") ||
    compareCodeUnits(a.code, b.code) ||
    compareCodeUnits(a.itemId ?? "", b.itemId ?? "")
  );
}

function issueKey(issue: LabelImportIssue): string {
  return [issue.code, issue.queryId ?? "", issue.itemId ?? ""].join("\u0000");
}

function sortLabels(labels: readonly EvalLabel[]): EvalLabel[] {
  return [...labels].sort((a, b) => compareCodeUnits(a.itemId, b.itemId));
}

function sameLabels(a: readonly EvalLabel[], b: readonly EvalLabel[]): boolean {
  const left = sortLabels(a);
  const right = sortLabels(b);
  return (
    left.length === right.length &&
    left.every((label, index) => label.itemId === right[index]?.itemId && label.relevance === right[index]?.relevance)
  );
}

function hasExistingLabels(query: Pick<EvalQuery, "labels" | "labeler">): boolean {
  return query.labels.length > 0 || query.labeler !== null;
}

/** 쿼리의 후보 풀(쿼리 자신 제외). */
function candidatePool(query: EvalQuery): Set<string> {
  return new Set((query.candidates ?? []).map((candidate) => candidate.itemId).filter((itemId) => itemId !== query.itemId));
}

export function importLabels(evalSet: EvalSet, labels: LabelsFile, options: ImportLabelsOptions): LabelImportResult {
  if (labels.evalSetVersion !== evalSet.evalSetVersion) {
    return { ok: false, errors: [{ code: "EVAL_SET_VERSION_MISMATCH", queryId: null, itemId: null }], evalSet: null, report: emptyReport() };
  }

  const queriesById = new Map<string, EvalQuery>();
  for (const query of evalSet.queries) if (!queriesById.has(query.queryId)) queriesById.set(query.queryId, query);

  const errors = new Map<string, LabelImportIssue>();
  const addError = (issue: LabelImportIssue): void => {
    errors.set(issueKey(issue), issue);
  };
  const entriesByQuery = new Map<string, Map<string, Relevance>>();
  const seenPairs = new Set<string>();
  for (const entry of labels.entries) {
    const query = queriesById.get(entry.queryId);
    if (query === undefined) {
      addError({ code: "UNKNOWN_QUERY_ID", queryId: entry.queryId, itemId: entry.itemId });
      continue;
    }
    const pairKey = `${entry.queryId}\u0000${entry.itemId}`;
    if (seenPairs.has(pairKey)) addError({ code: "DUPLICATE_ENTRY", queryId: entry.queryId, itemId: entry.itemId });
    seenPairs.add(pairKey);
    if (!candidatePool(query).has(entry.itemId)) addError({ code: "ITEM_NOT_IN_POOL", queryId: entry.queryId, itemId: entry.itemId });
    if (!isValidRelevance(entry.relevance)) {
      addError({ code: "INVALID_RELEVANCE", queryId: entry.queryId, itemId: entry.itemId });
      continue;
    }
    const byItem = entriesByQuery.get(entry.queryId) ?? new Map<string, Relevance>();
    byItem.set(entry.itemId, entry.relevance);
    entriesByQuery.set(entry.queryId, byItem);
  }
  if (errors.size > 0) {
    return { ok: false, errors: [...errors.values()].sort(issueOrder), evalSet: null, report: emptyReport() };
  }

  const report = emptyReport();
  const labeler = labels.labeler.trim();
  const labeledAt = labels.exportedAt.slice(0, 10);
  const queries = evalSet.queries.map((query): EvalQuery => {
    const entries = entriesByQuery.get(query.queryId);
    if (entries === undefined || entries.size === 0) {
      report.untouched += 1;
      return query;
    }
    const pool = candidatePool(query);
    const complete = pool.size > 0 && [...pool].every((itemId) => entries.has(itemId));
    if (!complete) {
      report.partial += 1;
      report.partialQueryIds.push(query.queryId);
      return query;
    }
    const newLabels = sortLabels([...entries.entries()].map(([itemId, relevance]) => ({ itemId, relevance })));
    const existing = hasExistingLabels(query);
    if (existing && query.labeler === labeler && query.labeledAt === labeledAt && sameLabels(query.labels, newLabels)) {
      report.unchanged += 1;
      return query;
    }
    if (existing && !options.overwrite) {
      report.conflict += 1;
      report.conflictQueryIds.push(query.queryId);
      return query;
    }
    report.imported += 1;
    if (existing) report.overwritten += 1;
    for (const label of newLabels) {
      const key = String(label.relevance);
      if (key === "0" || key === "1" || key === "2") report.relevanceDistribution[key] += 1;
    }
    return { ...query, labeler, labeledAt, labels: newLabels };
  });

  return { ok: true, errors: [], evalSet: { ...evalSet, queries }, report };
}
