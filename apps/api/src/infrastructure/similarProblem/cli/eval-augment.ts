import { parseArgs } from "node:util";
import { AUGMENT_DEPTH_MAX, augmentEvalSet, defaultAugmentedVersion, type AugmentReport } from "../evaluation/evalAugment";
import { EVAL_SET_VERSION_REGEX, acceptedPreviousEvalSetVersions, evalSetSchema } from "../evaluation/evalSetSchema";
import { runFileSchema, validateRunFile, type RunFile } from "../evaluation/runFileSchema";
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
  parsePositiveInt,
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
 * SP-2.2 후보 풀 보강 CLI(표준 IR 풀링, AI 없음). 평가셋 + 코퍼스 + 런 파일 여러 개 → 보강된 평가셋(+ 선택 보고서).
 * 쿼리마다 각 런의 top-`depth` 합집합을 후보에 더한다(자기 자신·기존 후보 제외, 기존 후보·라벨 불변).
 * 추가가 있으면 evalSetVersion을 새 버전(기본 `<in>.p<N>`)으로 바꾸고 계보(`augmentations`)를 남긴다.
 * 같은 입력으로 다시 실행하면 바이트 동일하고, 보강된 출력을 다시 넣으면 추가 0(입력 그대로).
 * 종료 코드: 0 성공 / 1 인자·경로·버전 이름 / 2 입력 읽기·스키마 / 3 평가셋·런·출력 검증 오류(파일을 쓰지 않음).
 */
export const EVAL_AUGMENT_USAGE =
  "사용법: pnpm -F api similar:eval-augment -- --eval-set <in.json> --corpus <normalized.jsonl> " +
  "--runs <run1.json,run2.json,...> --out <out.json> [--depth 10] [--eval-set-version <버전>] [--report <report.json>] " +
  "(--runs는 쉼표로 구분하며 쉼표가 들어간 경로는 지원하지 않음)";

export const DEFAULT_AUGMENT_DEPTH = 10;
export const MAX_AUGMENT_RUNS = 20;

export interface EvalAugmentCliOptions {
  evalSet: string;
  corpus: string;
  runs: string[];
  out: string;
  depth: number;
  evalSetVersion: string | null;
  report: string | null;
}

export function parseEvalAugmentArgs(argv: readonly string[]): ParseResult<EvalAugmentCliOptions> {
  let values: {
    "eval-set"?: string;
    corpus?: string;
    runs?: string;
    out?: string;
    depth?: string;
    "eval-set-version"?: string;
    report?: string;
  };
  try {
    ({ values } = parseArgs({
      args: stripLeadingDashDash(argv),
      options: {
        "eval-set": { type: "string" },
        corpus: { type: "string" },
        runs: { type: "string" },
        out: { type: "string" },
        depth: { type: "string" },
        "eval-set-version": { type: "string" },
        report: { type: "string" },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "인자 파싱 실패" };
  }
  const evalSet = requireNonEmpty(values["eval-set"], "--eval-set");
  if (typeof evalSet !== "string") return { ok: false, ...evalSet };
  const corpus = requireNonEmpty(values.corpus, "--corpus");
  if (typeof corpus !== "string") return { ok: false, ...corpus };
  const runsRaw = requireNonEmpty(values.runs, "--runs");
  if (typeof runsRaw !== "string") return { ok: false, ...runsRaw };
  const runs = runsRaw.split(",").map((piece) => piece.trim());
  if (runs.some((piece) => piece === "")) return { ok: false, error: "--runs에 빈 경로가 있습니다(쉼표로 구분)." };
  if (runs.length > MAX_AUGMENT_RUNS) return { ok: false, error: `--runs는 1~${MAX_AUGMENT_RUNS}개여야 합니다.` };
  const out = requireNonEmpty(values.out, "--out");
  if (typeof out !== "string") return { ok: false, ...out };
  const depth = parsePositiveInt(values.depth ?? String(DEFAULT_AUGMENT_DEPTH), "--depth", 1, AUGMENT_DEPTH_MAX);
  if (!depth.ok) return depth;
  const evalSetVersion = values["eval-set-version"] ?? null;
  if (evalSetVersion !== null && !EVAL_SET_VERSION_REGEX.test(evalSetVersion)) {
    return { ok: false, error: "--eval-set-version은 영문/숫자/_/./- 1~80자여야 합니다." };
  }
  let report: string | null = null;
  if (values.report !== undefined) {
    const checked = requireNonEmpty(values.report, "--report");
    if (typeof checked !== "string") return { ok: false, ...checked };
    report = checked;
  }
  return { ok: true, options: { evalSet, corpus, runs, out, depth: depth.value, evalSetVersion, report } };
}

export function resolveEvalAugmentPaths(options: EvalAugmentCliOptions, baseDir: string): EvalAugmentCliOptions {
  return {
    ...options,
    evalSet: resolveFromInitCwd(options.evalSet, baseDir),
    corpus: resolveFromInitCwd(options.corpus, baseDir),
    runs: options.runs.map((run) => resolveFromInitCwd(run, baseDir)),
    out: resolveFromInitCwd(options.out, baseDir),
    report: options.report === null ? null : resolveFromInitCwd(options.report, baseDir),
  };
}

export interface RunEvalAugmentResult {
  exitCode: number;
  report: AugmentReport | null;
}

function formatStats(stats: AugmentReport["poolSize"]["before"]): string {
  return `min=${stats.min ?? "-"} median=${stats.median ?? "-"} max=${stats.max ?? "-"}`;
}

const MAX_LOGGED_QUERY_IDS = 50;

function logQueryIds(label: string, queryIds: readonly string[], log: Log): void {
  if (queryIds.length === 0) return;
  const shown = queryIds.slice(0, MAX_LOGGED_QUERY_IDS);
  const more = queryIds.length > shown.length ? ` (외 ${queryIds.length - shown.length}건)` : "";
  log(`${label} ${shown.join(", ")}${more}`);
}

export function runEvalAugment(
  options: EvalAugmentCliOptions,
  log: Log = defaultLog,
  deps: { repoRoot?: string } = {},
): RunEvalAugmentResult {
  logSourceHeader(log);
  const started = performance.now();
  try {
    assertSafeOutputPath(options.out, "--out", deps);
    if (options.report !== null) assertSafeOutputPath(options.report, "--report", deps);
    assertDistinctPaths([
      { label: "--eval-set", path: options.evalSet },
      { label: "--corpus", path: options.corpus },
      ...options.runs.map((run, index) => ({ label: `--runs[${index + 1}]`, path: run })),
      { label: "--out", path: options.out },
      ...(options.report === null ? [] : [{ label: "--report", path: options.report }]),
    ]);
    const corpus = loadCorpus(options.corpus);
    const evalSet = readJsonFile(options.evalSet, "--eval-set", evalSetSchema);
    const lineage = acceptedPreviousEvalSetVersions(evalSet);
    const newVersion = options.evalSetVersion ?? defaultAugmentedVersion(evalSet);
    if (newVersion === evalSet.evalSetVersion || lineage.includes(newVersion)) {
      log(`[ERROR] EVAL_SET_VERSION_COLLISION: 새 버전 ${newVersion}이(가) 입력 버전 또는 계보와 같습니다(--eval-set-version으로 지정).`);
      return { exitCode: EXIT.USAGE, report: null };
    }
    const validation = validateEvalSet(evalSet, corpus);
    if (!validation.ok) {
      logValidationSummary(validation, log);
      return { exitCode: EXIT.VALIDATION_FAILED, report: null };
    }

    const runs: RunFile[] = [];
    for (const [index, runPath] of options.runs.entries()) {
      const label = `--runs[${index + 1}]`;
      const run = readJsonFile(runPath, label, runFileSchema);
      const runValidation = validateRunFile(run, corpus, evalSet);
      for (const error of runValidation.errors) {
        log(`[ERROR] ${label} ${error.code} queryId=${error.queryId ?? "-"} itemId=${error.itemId ?? "-"}`);
      }
      if (!runValidation.ok) return { exitCode: EXIT.VALIDATION_FAILED, report: null };
      if (run.corpusParserVersion !== evalSet.corpusParserVersion) {
        log(`[ERROR] ${label} RUN_PARSER_VERSION_MISMATCH runId=${run.runId}`);
        return { exitCode: EXIT.VALIDATION_FAILED, report: null };
      }
      runs.push(run);
    }
    const runIds = new Set<string>();
    for (const run of runs) {
      if (runIds.has(run.runId)) {
        log(`[ERROR] DUPLICATE_RUN_ID runId=${run.runId}`);
        return { exitCode: EXIT.VALIDATION_FAILED, report: null };
      }
      runIds.add(run.runId);
    }

    const augmented = augmentEvalSet(evalSet, runs, { depth: options.depth, newEvalSetVersion: newVersion });
    const output = parseOutputEvalSet(augmented.evalSet, log);
    if (output === null) return { exitCode: EXIT.VALIDATION_FAILED, report: null };
    const outputValidation = validateEvalSet(output, corpus);
    if (!outputValidation.ok) {
      logValidationSummary(outputValidation, log);
      return { exitCode: EXIT.VALIDATION_FAILED, report: null };
    }
    writeTextFile(options.out, toPrettyJson(output));
    const { report } = augmented;
    if (options.report !== null) writeTextFile(options.report, toPrettyJson(report));

    log(`evalSetVersion ${report.evalSetVersionIn} -> ${report.evalSetVersionOut} depth=${report.depth} changed=${report.changed}`);
    for (const run of report.runs) {
      log(
        `run ${run.runId}: candidatesAdded=${run.candidatesAdded} uniqueAdded=${run.uniqueAdded} ` +
          `resultsInEvalSet=${run.resultsInEvalSet} resultsNotInEvalSet=${run.resultsNotInEvalSet} queriesMissingFromRun=${run.queriesMissingFromRun}`,
      );
    }
    log(
      `totalAdded=${report.totalAdded} queriesAugmented=${report.queriesAugmented} queriesWithoutPool=${report.queriesWithoutPool} ` +
        `selfSkipped=${report.selfSkipped}`,
    );
    log(`poolSize before ${formatStats(report.poolSize.before)} | after ${formatStats(report.poolSize.after)}`);
    log(
      `labeledQueriesNotCoveringPool before=${report.labeledQueriesNotCoveringPool.before.count} ` +
        `after=${report.labeledQueriesNotCoveringPool.after.count} noLongerCovering=${report.labeledQueriesNoLongerCovering.count}`,
    );
    logQueryIds("[INFO] NO_LONGER_COVERING", report.labeledQueriesNoLongerCovering.queryIds, log);
    if (!report.changed) log("[WARN] NO_CANDIDATES_ADDED: 추가된 후보가 없어 입력을 그대로 썼습니다(버전·계보 변경 없음).");
    log(`lineage=${[...acceptedPreviousEvalSetVersions(output), output.evalSetVersion].join(" -> ")}`);
    logValidationSummary(outputValidation, log);
    log(`elapsedMs=${Math.round(performance.now() - started)}`);
    return { exitCode: EXIT.OK, report };
  } catch (error) {
    return { exitCode: exitCodeForError(error, log), report: null };
  }
}

if (isDirectExecution(import.meta.url)) {
  runCliMain(parseEvalAugmentArgs, resolveEvalAugmentPaths, (options) => runEvalAugment(options), EVAL_AUGMENT_USAGE, "SP-2.2 후보 풀 보강 실패");
}
