import path from "node:path";
import { parseAihubLabelText } from "../aihubLabelSchema";
import { normalizeAihubItem, type NormalizeItemStats } from "../normalizeAihubItem";
import {
  AIHUB_DATASET_ID,
  CONTENT_SOURCES,
  DIFFICULTIES,
  PARSER_VERSION,
  PROBLEM_TYPES,
  QUALITY_FLAGS,
  normalizedItemSchema,
  sortQualityFlags,
  type ContentSource,
  type NormalizedItem,
  type QualityFlag,
} from "../normalizedItemSchema";

/**
 * SP-1 정규화 파이프라인의 순수 핵심(파일시스템/네트워크/DB 접근 없음).
 * CLI(`normalize-aihub-items.ts`)가 파일을 읽어 `{ relativePath, rawText }`로 넘기면 여기서
 * 파싱 → 정규화 → 품질 플래그 → 정렬 → JSONL/리포트 생성까지 결정적으로 수행한다.
 *
 * 리포트에는 파일명/itemId/개수만 담고 문항 텍스트는 절대 넣지 않는다.
 */
export interface LabelFileInput {
  /** 입력 디렉터리 기준 NFC 상대 POSIX 경로. */
  relativePath: string;
  rawText: string;
}

export interface NormalizeFailure {
  file: string;
  reason: string;
}

export interface NormalizeReport {
  parserVersion: string;
  dataset: string;
  totals: { files: number; normalized: number; failed: number; skippedSymlinks: number };
  failures: NormalizeFailure[];
  qualityFlagCounts: Record<QualityFlag, number>;
  /** 정답 누락 비율(소수점 4자리 문자열). 정규화된 문항이 없으면 null. */
  missingAnswerRate: string | null;
  standards: { with2015: number; with2022: number; withNonBlank2009: number };
  distributions: {
    schoolGrade: Record<string, number>;
    difficulty: Record<string, number>;
    problemType: Record<string, number>;
    answerContentSource: Record<ContentSource, number>;
    solutionContentSource: Record<ContentSource, number>;
    classNumDistinctCount: Record<string, number>;
  };
  unknownClassNames: Record<string, number>;
  duplicateItemIds: string[];
}

export interface NormalizeRunResult {
  records: NormalizedItem[];
  failures: NormalizeFailure[];
  report: NormalizeReport;
  jsonl: string;
  reportJson: string;
}

export interface NormalizeRunOptions {
  /** CLI가 건너뛴 심볼릭 링크 개수(리포트 집계용). */
  skippedSymlinks?: number;
  /** CLI가 읽지 못한 파일의 상대경로(READ_ERROR 실패로 리포트에 포함). */
  readFailures?: readonly string[];
}

const UNKNOWN_KEY = "UNKNOWN";

/** 로케일과 무관한 코드 유닛 비교(localeCompare 사용 금지 — 환경마다 결과가 달라질 수 있음). */
export function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** 상대경로를 정렬한 뒤 앞의 N개만 남긴다(N이 null이면 전체). 파싱 전에 적용한다. */
export function applyLimit<T extends { relativePath: string }>(files: readonly T[], limit: number | null): T[] {
  const sorted = [...files].sort((a, b) => compareCodeUnits(a.relativePath, b.relativePath));
  return limit === null ? sorted : sorted.slice(0, limit);
}

function fileStem(relativePath: string): string {
  return path.posix.basename(relativePath).replace(/\.json$/i, "").normalize("NFC");
}

function sortedRecord(counts: Map<string, number>): Record<string, number> {
  const result: Record<string, number> = {};
  for (const key of [...counts.keys()].sort(compareCodeUnits)) {
    result[key] = counts.get(key) ?? 0;
  }
  return result;
}

function increment(counts: Map<string, number>, key: string): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function zeroCounts<T extends string>(keys: readonly T[]): Record<T, number> {
  const result = {} as Record<T, number>;
  for (const key of keys) {
    result[key] = 0;
  }
  return result;
}

export function normalizeAihubItems(
  inputs: readonly LabelFileInput[],
  options: NormalizeRunOptions = {},
): NormalizeRunResult {
  const sortedInputs = [...inputs].sort((a, b) => compareCodeUnits(a.relativePath, b.relativePath));
  const failures: NormalizeFailure[] = [];
  const normalized: Array<{ record: NormalizedItem; stats: NormalizeItemStats }> = [];
  for (const file of options.readFailures ?? []) {
    failures.push({ file, reason: "READ_ERROR" });
  }

  for (const input of sortedInputs) {
    try {
      const parsed = parseAihubLabelText(input.rawText);
      if (!parsed.ok) {
        failures.push({ file: input.relativePath, reason: parsed.reason });
        continue;
      }
      normalized.push(normalizeAihubItem(parsed.label, input.relativePath));
    } catch {
      // 예상치 못한 예외도 파일 단위로 격리한다(메시지에 원문이 섞일 수 있어 고정 코드만 남김).
      failures.push({ file: input.relativePath, reason: "NORMALIZE_ERROR" });
    }
  }

  // 후처리: 파일 전체를 본 뒤에만 알 수 있는 플래그.
  const idCounts = new Map<string, number>();
  for (const { record } of normalized) {
    increment(idCounts, record.itemId.normalize("NFC"));
  }
  const duplicateItemIds = [...idCounts.entries()]
    .filter(([, count]) => count > 1)
    .map(([id]) => id)
    .sort(compareCodeUnits);
  const duplicateSet = new Set(duplicateItemIds);

  const finalized = normalized.map(({ record, stats }) => {
    const extra: QualityFlag[] = [];
    const nfcId = record.itemId.normalize("NFC");
    if (duplicateSet.has(nfcId)) extra.push("DUPLICATE_ITEM_ID");
    if (fileStem(record.sourceFile) !== nfcId) extra.push("ITEM_ID_FILENAME_MISMATCH");
    const next = normalizedItemSchema.parse({
      ...record,
      qualityFlags: sortQualityFlags([...record.qualityFlags, ...extra]),
    });
    return { record: next, stats };
  });

  finalized.sort(
    (a, b) =>
      compareCodeUnits(a.record.itemId.normalize("NFC"), b.record.itemId.normalize("NFC")) ||
      compareCodeUnits(a.record.sourceFile, b.record.sourceFile),
  );
  failures.sort((a, b) => compareCodeUnits(a.file, b.file) || compareCodeUnits(a.reason, b.reason));

  const records = finalized.map(({ record }) => record);
  const report = buildReport(
    finalized,
    failures,
    sortedInputs.length + (options.readFailures?.length ?? 0),
    duplicateItemIds,
    options.skippedSymlinks ?? 0,
  );

  return {
    records,
    failures,
    report,
    jsonl: records.map((record) => `${JSON.stringify(record)}\n`).join(""),
    reportJson: `${JSON.stringify(report, null, 2)}\n`,
  };
}

function buildReport(
  items: ReadonlyArray<{ record: NormalizedItem; stats: NormalizeItemStats }>,
  failures: NormalizeFailure[],
  totalFiles: number,
  duplicateItemIds: string[],
  skippedSymlinks: number,
): NormalizeReport {
  const qualityFlagCounts = zeroCounts(QUALITY_FLAGS);
  const schoolGrade = new Map<string, number>();
  const difficulty = new Map<string, number>(DIFFICULTIES.map((key) => [key, 0]));
  const problemType = new Map<string, number>(PROBLEM_TYPES.map((key) => [key, 0]));
  const answerContentSource = zeroCounts(CONTENT_SOURCES);
  const solutionContentSource = zeroCounts(CONTENT_SOURCES);
  const classNumDistinctCount = new Map<string, number>();
  const unknownClassNames = new Map<string, number>();
  let with2015 = 0;
  let with2022 = 0;
  let withNonBlank2009 = 0;

  for (const { record, stats } of items) {
    for (const flag of record.qualityFlags) {
      qualityFlagCounts[flag] += 1;
    }
    increment(schoolGrade, `${record.school ?? UNKNOWN_KEY} ${record.grade ?? UNKNOWN_KEY}`);
    increment(difficulty, record.difficulty ?? UNKNOWN_KEY);
    increment(problemType, record.problemType ?? UNKNOWN_KEY);
    answerContentSource[record.contentSources.answer] += 1;
    solutionContentSource[record.contentSources.solution] += 1;
    increment(classNumDistinctCount, String(stats.classNumDistinctCount));
    for (const name of stats.unknownClassNames) {
      increment(unknownClassNames, name);
    }
    if (record.standards2015.length > 0) with2015 += 1;
    if (record.standards2022.length > 0) with2022 += 1;
    if (stats.hasNonBlank2009Standard) withNonBlank2009 += 1;
  }

  return {
    parserVersion: PARSER_VERSION,
    dataset: AIHUB_DATASET_ID,
    totals: { files: totalFiles, normalized: items.length, failed: failures.length, skippedSymlinks },
    failures: failures.map((failure) => ({ file: failure.file, reason: failure.reason })),
    qualityFlagCounts,
    missingAnswerRate: items.length === 0 ? null : (qualityFlagCounts.MISSING_ANSWER / items.length).toFixed(4),
    standards: { with2015, with2022, withNonBlank2009 },
    distributions: {
      schoolGrade: sortedRecord(schoolGrade),
      difficulty: sortedRecord(difficulty),
      problemType: sortedRecord(problemType),
      answerContentSource,
      solutionContentSource,
      classNumDistinctCount: sortedRecord(classNumDistinctCount),
    },
    unknownClassNames: sortedRecord(unknownClassNames),
    duplicateItemIds,
  };
}
