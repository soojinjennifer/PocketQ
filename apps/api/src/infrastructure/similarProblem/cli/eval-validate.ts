import { parseArgs } from "node:util";
import { evalSetSchema } from "../evaluation/evalSetSchema";
import { validateEvalSet, type EvalSetValidationReport } from "../evaluation/validateEvalSet";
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

/** SP-2 평가셋 검증 CLI. 오류가 있으면 종료 코드 3. 리포트에는 queryId/itemId/코드/개수만 담는다. */
export const EVAL_VALIDATE_USAGE =
  "사용법: pnpm -F api similar:eval-validate -- --corpus <normalized.jsonl> --eval-set <evalset.json> [--report <report.json>]";

export interface EvalValidateCliOptions {
  corpus: string;
  evalSet: string;
  report: string | null;
}

export function parseEvalValidateArgs(argv: readonly string[]): ParseResult<EvalValidateCliOptions> {
  let values: { corpus?: string; "eval-set"?: string; report?: string };
  try {
    ({ values } = parseArgs({
      args: stripLeadingDashDash(argv),
      options: { corpus: { type: "string" }, "eval-set": { type: "string" }, report: { type: "string" } },
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "인자 파싱 실패" };
  }
  const corpus = requireNonEmpty(values.corpus, "--corpus");
  if (typeof corpus !== "string") return { ok: false, ...corpus };
  const evalSet = requireNonEmpty(values["eval-set"], "--eval-set");
  if (typeof evalSet !== "string") return { ok: false, ...evalSet };
  if (values.report !== undefined && values.report.trim() === "") return { ok: false, error: "--report가 비어 있습니다." };
  return { ok: true, options: { corpus, evalSet, report: values.report ?? null } };
}

export function resolveEvalValidatePaths(options: EvalValidateCliOptions, baseDir: string): EvalValidateCliOptions {
  return {
    corpus: resolveFromInitCwd(options.corpus, baseDir),
    evalSet: resolveFromInitCwd(options.evalSet, baseDir),
    report: options.report === null ? null : resolveFromInitCwd(options.report, baseDir),
  };
}

export interface RunEvalValidateResult {
  exitCode: number;
  report: EvalSetValidationReport | null;
}

export function runEvalValidate(
  options: EvalValidateCliOptions,
  log: Log = defaultLog,
  deps: { repoRoot?: string } = {},
): RunEvalValidateResult {
  logSourceHeader(log);
  try {
    if (options.report !== null) {
      assertSafeOutputPath(options.report, "--report", deps);
      assertDistinctPaths([
        { label: "--corpus", path: options.corpus },
        { label: "--eval-set", path: options.evalSet },
        { label: "--report", path: options.report },
      ]);
    }
    const corpus = loadCorpus(options.corpus);
    const evalSet = readJsonFile(options.evalSet, "--eval-set", evalSetSchema);
    const report = validateEvalSet(evalSet, corpus);
    if (options.report !== null) writeTextFile(options.report, toPrettyJson(report));
    logValidationSummary(report, log);
    return { exitCode: report.ok ? EXIT.OK : EXIT.VALIDATION_FAILED, report };
  } catch (error) {
    return { exitCode: exitCodeForError(error, log), report: null };
  }
}

if (isDirectExecution(import.meta.url)) {
  runCliMain(parseEvalValidateArgs, resolveEvalValidatePaths, (options) => runEvalValidate(options), EVAL_VALIDATE_USAGE, "SP-2 평가셋 검증 실패");
}
