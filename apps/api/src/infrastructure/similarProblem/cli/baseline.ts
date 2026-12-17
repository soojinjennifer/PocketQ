import { parseArgs } from "node:util";
import { runLexical } from "../evaluation/baselines/lexicalTfidf";
import { runStandardMatch } from "../evaluation/baselines/standardMatch";
import { RUN_ID_REGEX, evalSetSchema } from "../evaluation/evalSetSchema";
import { validateRunFile, type RunFile } from "../evaluation/runFileSchema";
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
 * SP-2 베이스라인 검색기 CLI(AI 없음). 평가셋의 모든 쿼리(미라벨 포함)에 대해 런 파일을 만든다.
 * 평가셋 검증에 실패하면 종료 코드 3.
 */
export const BASELINE_USAGE =
  "사용법: pnpm -F api similar:baseline -- --method standard-match|lexical --corpus <normalized.jsonl> " +
  "--eval-set <evalset.json> --out <run.json> [--depth 100] [--restrict-area] [--run-id <id>]";

export const BASELINE_METHODS = ["standard-match", "lexical"] as const;
export type BaselineMethod = (typeof BASELINE_METHODS)[number];
export const DEFAULT_DEPTH = 100;

export interface BaselineCliOptions {
  method: BaselineMethod;
  corpus: string;
  evalSet: string;
  out: string;
  depth: number;
  restrictArea: boolean;
  runId: string | null;
}

export function parseBaselineArgs(argv: readonly string[]): ParseResult<BaselineCliOptions> {
  let values: {
    method?: string;
    corpus?: string;
    "eval-set"?: string;
    out?: string;
    depth?: string;
    "restrict-area"?: boolean;
    "run-id"?: string;
  };
  try {
    ({ values } = parseArgs({
      args: stripLeadingDashDash(argv),
      options: {
        method: { type: "string" },
        corpus: { type: "string" },
        "eval-set": { type: "string" },
        out: { type: "string" },
        depth: { type: "string" },
        "restrict-area": { type: "boolean", default: false },
        "run-id": { type: "string" },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "인자 파싱 실패" };
  }
  const method = BASELINE_METHODS.find((candidate) => candidate === values.method);
  if (method === undefined) return { ok: false, error: "--method는 standard-match 또는 lexical이어야 합니다." };
  const corpus = requireNonEmpty(values.corpus, "--corpus");
  if (typeof corpus !== "string") return { ok: false, ...corpus };
  const evalSet = requireNonEmpty(values["eval-set"], "--eval-set");
  if (typeof evalSet !== "string") return { ok: false, ...evalSet };
  const out = requireNonEmpty(values.out, "--out");
  if (typeof out !== "string") return { ok: false, ...out };
  const depth = parsePositiveInt(values.depth ?? String(DEFAULT_DEPTH), "--depth", 1, 1000);
  if (!depth.ok) return depth;
  const restrictArea = values["restrict-area"] ?? false;
  if (restrictArea && method === "standard-match") {
    return { ok: false, error: "--restrict-area는 lexical에서만 쓸 수 있습니다(standard-match는 이미 areaKey 기준)." };
  }
  const runId = values["run-id"] ?? null;
  if (runId !== null && !RUN_ID_REGEX.test(runId)) return { ok: false, error: "--run-id는 영문/숫자/_/./- 1~80자여야 합니다." };
  return { ok: true, options: { method, corpus, evalSet, out, depth: depth.value, restrictArea, runId } };
}

export function resolveBaselinePaths(options: BaselineCliOptions, baseDir: string): BaselineCliOptions {
  return {
    ...options,
    corpus: resolveFromInitCwd(options.corpus, baseDir),
    evalSet: resolveFromInitCwd(options.evalSet, baseDir),
    out: resolveFromInitCwd(options.out, baseDir),
  };
}

export interface RunBaselineResult {
  exitCode: number;
  run: RunFile | null;
}

export function runBaseline(
  options: BaselineCliOptions,
  log: Log = defaultLog,
  deps: { repoRoot?: string } = {},
): RunBaselineResult {
  logSourceHeader(log);
  const started = performance.now();
  try {
    assertSafeOutputPath(options.out, "--out", deps);
    assertDistinctPaths([
      { label: "--corpus", path: options.corpus },
      { label: "--eval-set", path: options.evalSet },
      { label: "--out", path: options.out },
    ]);
    const corpus = loadCorpus(options.corpus);
    const evalSet = readJsonFile(options.evalSet, "--eval-set", evalSetSchema);
    const validation = validateEvalSet(evalSet, corpus);
    if (!validation.ok) {
      logValidationSummary(validation, log);
      return { exitCode: EXIT.VALIDATION_FAILED, run: null };
    }
    const runOptions = { depth: options.depth, ...(options.runId === null ? {} : { runId: options.runId }) };
    const run =
      options.method === "standard-match"
        ? runStandardMatch(evalSet, corpus, runOptions)
        : runLexical(evalSet, corpus, { ...runOptions, restrictArea: options.restrictArea });
    const runValidation = validateRunFile(run, corpus, evalSet);
    if (!runValidation.ok) {
      for (const error of runValidation.errors) log(`[ERROR] ${error.code} queryId=${error.queryId ?? "-"} itemId=${error.itemId ?? "-"}`);
      return { exitCode: EXIT.VALIDATION_FAILED, run: null };
    }
    writeTextFile(options.out, toPrettyJson(run));
    const lengths = run.results.map((result) => result.ranked.length);
    const empty = lengths.filter((length) => length === 0).length;
    const total = lengths.reduce((sum, length) => sum + length, 0);
    log(
      `runId=${run.runId}, queries=${run.results.length}, emptyResults=${empty}, ` +
        `meanRanked=${lengths.length === 0 ? 0 : Math.round((total / lengths.length) * 100) / 100}`,
    );
    log(`elapsedMs=${Math.round(performance.now() - started)}`);
    return { exitCode: EXIT.OK, run };
  } catch (error) {
    return { exitCode: exitCodeForError(error, log), run: null };
  }
}

if (isDirectExecution(import.meta.url)) {
  runCliMain(parseBaselineArgs, resolveBaselinePaths, (options) => runBaseline(options), BASELINE_USAGE, "SP-2 베이스라인 실패");
}
