import { parseArgs } from "node:util";
import { evalSetSchema } from "../evaluation/evalSetSchema";
import { importLabels, type LabelImportReport } from "../evaluation/importLabels";
import { labelsFileSchema } from "../evaluation/labelsFileSchema";
import { validateEvalSet } from "../evaluation/validateEvalSet";
import {
  EXIT,
  assertDistinctPaths,
  assertSafeOutputPath,
  defaultLog,
  exitCodeForError,
  isDirectExecution,
  loadCorpus,
  logSourceHeader,
  logValidationSummary,
  parseOutputEvalSet,
  readJsonFile,
  requireNonEmpty,
  resolveFromInitCwd,
  runCliMain,
  stripLeadingDashDash,
  toPrettyJson,
  writeTextFile,
  type Log,
  type ParseResult,
} from "./evalCliShared";

/**
 * SP-2.1 라벨 가져오기 CLI. 브라우저 라벨링 페이지가 내보낸 라벨 파일(`sp2-labels-v1`)을 평가셋 초안에 반영한다.
 * 후보 풀 전체가 라벨된 쿼리만 반영하고(부분 라벨 쿼리는 건너뜀), 이미 라벨된 쿼리는 `--overwrite`일 때만 교체한다.
 * SP-2.2: 풀링 보강된 평가셋에는 계보의 이전 버전 라벨 파일도 받고, 기존 라벨 + 새 후보 라벨로 풀이 완성되면 extended로 반영한다
 * (규칙은 `importLabels.ts` 참조).
 * 출력은 `evalSetSchema`와 `validateEvalSet`(오류 0)을 통과해야만 쓴다. 로그에는 개수·queryId·코드만 쓴다.
 * 종료 코드: 0 성공 / 1 인자·경로 / 2 입력 읽기·스키마 / 3 가져오기·검증 오류(파일을 쓰지 않음).
 */
export const LABEL_IMPORT_USAGE =
  "사용법: pnpm -F api similar:label-import -- --eval-set <draft.json> --labels <labels.json> " +
  "--corpus <normalized.jsonl> --out <labeled.json> [--overwrite]";

export interface LabelImportCliOptions {
  evalSet: string;
  labels: string;
  corpus: string;
  out: string;
  overwrite: boolean;
}

export function parseLabelImportArgs(argv: readonly string[]): ParseResult<LabelImportCliOptions> {
  let values: { "eval-set"?: string; labels?: string; corpus?: string; out?: string; overwrite?: boolean };
  try {
    ({ values } = parseArgs({
      args: stripLeadingDashDash(argv),
      options: {
        "eval-set": { type: "string" },
        labels: { type: "string" },
        corpus: { type: "string" },
        out: { type: "string" },
        overwrite: { type: "boolean", default: false },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "인자 파싱 실패" };
  }
  const evalSet = requireNonEmpty(values["eval-set"], "--eval-set");
  if (typeof evalSet !== "string") return { ok: false, ...evalSet };
  const labels = requireNonEmpty(values.labels, "--labels");
  if (typeof labels !== "string") return { ok: false, ...labels };
  const corpus = requireNonEmpty(values.corpus, "--corpus");
  if (typeof corpus !== "string") return { ok: false, ...corpus };
  const out = requireNonEmpty(values.out, "--out");
  if (typeof out !== "string") return { ok: false, ...out };
  return { ok: true, options: { evalSet, labels, corpus, out, overwrite: values.overwrite === true } };
}

export function resolveLabelImportPaths(options: LabelImportCliOptions, baseDir: string): LabelImportCliOptions {
  return {
    ...options,
    evalSet: resolveFromInitCwd(options.evalSet, baseDir),
    labels: resolveFromInitCwd(options.labels, baseDir),
    corpus: resolveFromInitCwd(options.corpus, baseDir),
    out: resolveFromInitCwd(options.out, baseDir),
  };
}

export interface RunLabelImportResult {
  exitCode: number;
  report: LabelImportReport | null;
}

const MAX_LOGGED_QUERY_IDS = 50;

function logQueryIds(label: string, queryIds: readonly string[], log: Log): void {
  if (queryIds.length === 0) return;
  const shown = queryIds.slice(0, MAX_LOGGED_QUERY_IDS);
  const more = queryIds.length > shown.length ? ` (외 ${queryIds.length - shown.length}건)` : "";
  log(`${label} ${shown.join(", ")}${more}`);
}

export function runLabelImport(
  options: LabelImportCliOptions,
  log: Log = defaultLog,
  deps: { repoRoot?: string } = {},
): RunLabelImportResult {
  logSourceHeader(log);
  try {
    assertSafeOutputPath(options.out, "--out", deps);
    assertDistinctPaths([
      { label: "--eval-set", path: options.evalSet },
      { label: "--labels", path: options.labels },
      { label: "--corpus", path: options.corpus },
      { label: "--out", path: options.out },
    ]);
    const corpus = loadCorpus(options.corpus);
    const evalSet = readJsonFile(options.evalSet, "--eval-set", evalSetSchema);
    const labels = readJsonFile(options.labels, "--labels", labelsFileSchema);
    const imported = importLabels(evalSet, labels, { overwrite: options.overwrite });
    if (!imported.ok || imported.evalSet === null) {
      for (const error of imported.errors.slice(0, MAX_LOGGED_QUERY_IDS)) {
        log(`[ERROR] ${error.code} queryId=${error.queryId ?? "-"} itemId=${error.itemId ?? "-"}`);
      }
      if (imported.errors.length > MAX_LOGGED_QUERY_IDS) log(`[ERROR] ... 외 ${imported.errors.length - MAX_LOGGED_QUERY_IDS}건`);
      return { exitCode: EXIT.VALIDATION_FAILED, report: null };
    }
    const output = parseOutputEvalSet(imported.evalSet, log);
    if (output === null) return { exitCode: EXIT.VALIDATION_FAILED, report: null };
    const validation = validateEvalSet(output, corpus);
    if (!validation.ok) {
      logValidationSummary(validation, log);
      return { exitCode: EXIT.VALIDATION_FAILED, report: null };
    }
    writeTextFile(options.out, toPrettyJson(output));

    const { report } = imported;
    log(
      `imported=${report.imported} overwritten=${report.overwritten} unchanged=${report.unchanged} ` +
        `partial=${report.partial} untouched=${report.untouched} conflict=${report.conflict}`,
    );
    log(
      `extended=${report.extended} labelsEvalSetVersion=${report.labelsEvalSetVersion} ` +
        `lineage=${report.acceptedViaLineage ? "previous" : "same"}`,
    );
    if (report.acceptedViaLineage) {
      log(`[WARN] LABELS_FROM_PREVIOUS_VERSION ${report.labelsEvalSetVersion} -> ${output.evalSetVersion} (계보로 수용)`);
    }
    log(`relevance 0=${report.relevanceDistribution["0"]} 1=${report.relevanceDistribution["1"]} 2=${report.relevanceDistribution["2"]}`);
    logQueryIds("[WARN] PARTIAL_SKIPPED", report.partialQueryIds, log);
    logQueryIds("[WARN] CONFLICT_KEPT (--overwrite로 교체)", report.conflictQueryIds, log);
    logQueryIds("[INFO] EXTENDED", report.extendedQueryIds, log);
    logValidationSummary(validation, log);
    return { exitCode: EXIT.OK, report };
  } catch (error) {
    return { exitCode: exitCodeForError(error, log), report: null };
  }
}

if (isDirectExecution(import.meta.url)) {
  runCliMain(parseLabelImportArgs, resolveLabelImportPaths, (options) => runLabelImport(options), LABEL_IMPORT_USAGE, "SP-2.1 라벨 가져오기 실패");
}
