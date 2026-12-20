import { compareCodeUnits } from "../cli/normalizeAihubItems.core";
import { acceptedPreviousEvalSetVersions, isValidRelevance, type EvalLabel, type EvalQuery, type EvalSet, type Relevance } from "./evalSetSchema";
import type { LabelsFile } from "./labelsFileSchema";

/**
 * SP-2.1 라벨 가져오기(순수 함수). 브라우저 페이지가 내보낸 라벨 파일을 평가셋 초안에 반영한다.
 *
 * - 라벨 파일의 evalSetVersion은 평가셋과 같거나, 평가셋이 계보(`augmentations`)로 선언한 이전 버전이어야 한다(SP-2.2).
 * - 오류가 하나라도 있으면 아무것도 반영하지 않는다(`ok=false`, `evalSet=null`).
 * - 쿼리 분류(평가셋 순서). E = 파일 항목, L = 평가셋의 기존 라벨, P = 후보 풀(자기 자신 제외),
 *   D = E와 L에 모두 있는데 relevance가 다른 itemId, "기존 있음" = labels ≥1 또는 labeler 있음(labeler는 trim 비교):
 *   - untouched: E가 비어 있음 → 그대로.
 *   1. partial: P가 비었거나 L ∪ E가 P를 다 덮지 못함 → 건너뛴다(라벨 안 된 후보는 채점에서 0이므로).
 *   2. imported: 기존 없음 → labels = E(itemId 정렬), labeler(trim), labeledAt = exportedAt의 UTC 날짜.
 *   3. overwrite이고 E ⊇ P → SP-2.1 교체(labeler·labeledAt·labels가 모두 같으면 unchanged, 아니면 통째 교체 overwritten).
 *   4. D가 있음 → overwrite가 아니면 conflict(그대로), overwrite면 L ∪ E(E 우선, 풀 밖 L 유지)로 overwritten.
 *   5. D가 없고 E의 itemId가 모두 L에 있음 → unchanged(같은 라벨을 다른 날 다시 가져와도 conflict가 아니다).
 *   6. D가 없고 E가 새 itemId를 더하는데 labeler가 다름 → overwrite가 아니면 conflict, overwrite면 L ∪ E로 overwritten.
 *   7. 그 밖(같은 labeler가 새 후보 라벨만 더함) → extended: labels = L ∪ E(itemId 정렬), labeler 유지,
 *      labeledAt = exportedAt의 UTC 날짜. 풀링 보강 뒤 "기존 라벨 + 새 후보 라벨 = 완료"가 이 경로다.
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
  /** 이번에 반영된(imported) 쿼리의 결과 라벨 기준 relevance 분포. */
  relevanceDistribution: Record<"0" | "1" | "2", number>;
  /** SP-2.2: 라벨 파일의 evalSetVersion. */
  labelsEvalSetVersion: string;
  /** SP-2.2: 라벨 파일이 평가셋 계보의 이전 버전이라 받아들였는지. */
  acceptedViaLineage: boolean;
  /** SP-2.2: 기존 라벨에 새 후보 라벨을 더해 완료된 쿼리 수(imported에 포함). */
  extended: number;
  extendedQueryIds: string[];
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

function emptyReport(labelsEvalSetVersion: string, acceptedViaLineage: boolean): LabelImportReport {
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
    labelsEvalSetVersion,
    acceptedViaLineage,
    extended: 0,
    extendedQueryIds: [],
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
  const sameVersion = labels.evalSetVersion === evalSet.evalSetVersion;
  const viaLineage = !sameVersion && acceptedPreviousEvalSetVersions(evalSet).includes(labels.evalSetVersion);
  if (!sameVersion && !viaLineage) {
    return {
      ok: false,
      errors: [{ code: "EVAL_SET_VERSION_MISMATCH", queryId: null, itemId: null }],
      evalSet: null,
      report: emptyReport(labels.evalSetVersion, false),
    };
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
    return { ok: false, errors: [...errors.values()].sort(issueOrder), evalSet: null, report: emptyReport(labels.evalSetVersion, viaLineage) };
  }

  const report = emptyReport(labels.evalSetVersion, viaLineage);
  const labeler = labels.labeler.trim();
  const labeledAt = labels.exportedAt.slice(0, 10);
  const applied = (next: EvalQuery): EvalQuery => {
    report.imported += 1;
    for (const label of next.labels) {
      const key = String(label.relevance);
      if (key === "0" || key === "1" || key === "2") report.relevanceDistribution[key] += 1;
    }
    return next;
  };
  const queries = evalSet.queries.map((query): EvalQuery => {
    const entries = entriesByQuery.get(query.queryId);
    if (entries === undefined || entries.size === 0) {
      report.untouched += 1;
      return query;
    }
    const pool = candidatePool(query);
    const existingById = new Map(query.labels.map((label) => [label.itemId, label.relevance] as const));
    const covered = pool.size > 0 && [...pool].every((itemId) => entries.has(itemId) || existingById.has(itemId));
    if (!covered) {
      report.partial += 1;
      report.partialQueryIds.push(query.queryId);
      return query;
    }
    const fileLabels = sortLabels([...entries.entries()].map(([itemId, relevance]) => ({ itemId, relevance })));
    const existing = hasExistingLabels(query);
    if (!existing) return applied({ ...query, labeler, labeledAt, labels: fileLabels });

    const fileCoversPool = [...pool].every((itemId) => entries.has(itemId));
    if (options.overwrite && fileCoversPool) {
      if (query.labeler === labeler && query.labeledAt === labeledAt && sameLabels(query.labels, fileLabels)) {
        report.unchanged += 1;
        return query;
      }
      report.overwritten += 1;
      return applied({ ...query, labeler, labeledAt, labels: fileLabels });
    }
    const merged = (): EvalLabel[] => {
      const byId = new Map(existingById);
      for (const [itemId, relevance] of entries) byId.set(itemId, relevance);
      return sortLabels([...byId.entries()].map(([itemId, relevance]) => ({ itemId, relevance })));
    };
    const keepOrOverwrite = (): EvalQuery => {
      if (!options.overwrite) {
        report.conflict += 1;
        report.conflictQueryIds.push(query.queryId);
        return query;
      }
      report.overwritten += 1;
      return applied({ ...query, labeler, labeledAt, labels: merged() });
    };
    const differing = [...entries].some(([itemId, relevance]) => existingById.has(itemId) && existingById.get(itemId) !== relevance);
    if (differing) return keepOrOverwrite();
    const addsNew = [...entries.keys()].some((itemId) => !existingById.has(itemId));
    if (!addsNew) {
      report.unchanged += 1;
      return query;
    }
    if ((query.labeler ?? "").trim() !== labeler) return keepOrOverwrite();
    report.extended += 1;
    report.extendedQueryIds.push(query.queryId);
    return applied({ ...query, labeledAt, labels: merged() });
  });

  return { ok: true, errors: [], evalSet: { ...evalSet, queries }, report };
}
