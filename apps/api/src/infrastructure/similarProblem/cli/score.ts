import { parseArgs } from "node:util";
import { evalSetSchema } from "../evaluation/evalSetSchema";
import { runFileSchema, validateRunFile } from "../evaluation/runFileSchema";
import { scoreReportSchema, scoreRun, type MetricBlock, type ScoreReport } from "../evaluation/scoreRun";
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
 * SP-2 채점 CLI. 런 파일 + 평가셋 + 코퍼스 → 점수 리포트(JSON) + 요약 출력.
 * 라벨된 쿼리가 없으면 status=NOT_VERIFIED_NO_LABELS(종료 코드 0)로 "NOT VERIFIED"를 출력한다.
 */
export const SCORE_USAGE =
  "사용법: pnpm -F api similar:score -- --corpus <normalized.jsonl> --eval-set <evalset.json> --run <run.json> --out <score.json>";

export interface ScoreCliOptions {
  corpus: string;
  evalSet: string;
  run: string;
  out: string;
}

export function parseScoreArgs(argv: readonly string[]): ParseResult<ScoreCliOptions> {
  let values: { corpus?: string; "eval-set"?: string; run?: string; out?: string };
  try {
    ({ values } = parseArgs({
      args: stripLeadingDashDash(argv),
      options: {
        corpus: { type: "string" },
        "eval-set": { type: "string" },
        run: { type: "string" },
        out: { type: "string" },
      },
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
  const run = requireNonEmpty(values.run, "--run");
  if (typeof run !== "string") return { ok: false, ...run };
  const out = requireNonEmpty(values.out, "--out");
  if (typeof out !== "string") return { ok: false, ...out };
  return { ok: true, options: { corpus, evalSet, run, out } };
}

export function resolveScorePaths(options: ScoreCliOptions, baseDir: string): ScoreCliOptions {
  return {
    corpus: resolveFromInitCwd(options.corpus, baseDir),
    evalSet: resolveFromInitCwd(options.evalSet, baseDir),
    run: resolveFromInitCwd(options.run, baseDir),
    out: resolveFromInitCwd(options.out, baseDir),
  };
}

function formatMetric(value: { mean: number | null; n: number }): string {
  return `${value.mean === null ? "-" : value.mean.toFixed(6)} (n=${value.n})`;
}

export function formatBlock(label: string, block: MetricBlock): string {
  return [
    `${label}: queries=${block.queries}`,
    `R@5=${formatMetric(block.recallAt5)}`,
    `R@10=${formatMetric(block.recallAt10)}`,
    `nDCG@5=${formatMetric(block.ndcgAt5)}`,
    `nDCG@10=${formatMetric(block.ndcgAt10)}`,
    `MRR@10=${formatMetric(block.mrrAt10)}`,
    `top1Code=${formatMetric(block.top1StandardMatch)}`,
    `top1Area=${formatMetric(block.top1AreaMatch)}`,
    `Hit@5rel1=${formatMetric(block.hitAt5Rel1)}`,
    `unj@5=${formatMetric(block.unjudgedAt5)}`,
    `unj@10=${formatMetric(block.unjudgedAt10)}`,
  ].join(" | ");
}

export interface RunScoreResult {
  exitCode: number;
  report: ScoreReport | null;
}

export function runScore(options: ScoreCliOptions, log: Log = defaultLog, deps: { repoRoot?: string } = {}): RunScoreResult {
  logSourceHeader(log);
  const started = performance.now();
  try {
    assertSafeOutputPath(options.out, "--out", deps);
    assertDistinctPaths([
      { label: "--corpus", path: options.corpus },
      { label: "--eval-set", path: options.evalSet },
      { label: "--run", path: options.run },
      { label: "--out", path: options.out },
    ]);
    const corpus = loadCorpus(options.corpus);
    const evalSet = readJsonFile(options.evalSet, "--eval-set", evalSetSchema);
    const run = readJsonFile(options.run, "--run", runFileSchema);
    const evalValidation = validateEvalSet(evalSet, corpus);
    if (!evalValidation.ok) {
      logValidationSummary(evalValidation, log);
      return { exitCode: EXIT.VALIDATION_FAILED, report: null };
    }
    const runValidation = validateRunFile(run, corpus, evalSet);
    for (const error of runValidation.errors) {
      log(`[ERROR] ${error.code} queryId=${error.queryId ?? "-"} itemId=${error.itemId ?? "-"}`);
    }
    if (!runValidation.ok) return { exitCode: EXIT.VALIDATION_FAILED, report: null };
    if (runValidation.selfInResults > 0) log(`[WARN] SELF_IN_RESULTS x${runValidation.selfInResults} (relevance 0으로 계산)`);
    if (runValidation.resultsNotInEvalSet > 0) {
      log(`[WARN] RESULT_QUERY_NOT_IN_EVAL_SET x${runValidation.resultsNotInEvalSet} (무시)`);
    }

    const report = scoreReportSchema.parse(scoreRun(evalSet, run, corpus));
    writeTextFile(options.out, toPrettyJson(report));

    log(`runId=${report.runId}, evalSetVersion=${report.evalSetVersion}, status=${report.config.status}`);
    log(
      `evalQueries=${report.counts.evalQueries}, labeled=${report.counts.labeledQueries}, ` +
        `unlabeledIgnored=${report.counts.unlabeledQueriesIgnored}, missingFromRun=${report.counts.labeledQueriesMissingFromRun}, ` +
        `withoutRel2=${report.counts.queriesWithoutRel2}, misRetrievals=${report.misRetrievals.length}`,
    );
    if (report.config.status === "NOT_VERIFIED_NO_LABELS") {
      log("NOT VERIFIED — 라벨된 쿼리가 없어 지표를 계산하지 않았습니다.");
    } else {
      log(formatBlock("overall", report.overall));
      for (const [sliceName, blocks] of Object.entries(report.slices)) {
        for (const [key, block] of Object.entries(blocks)) log(formatBlock(`${sliceName}=${key}`, block));
      }
    }
    log(`elapsedMs=${Math.round(performance.now() - started)}`);
    return { exitCode: EXIT.OK, report };
  } catch (error) {
    return { exitCode: exitCodeForError(error, log), report: null };
  }
}

if (isDirectExecution(import.meta.url)) {
  runCliMain(parseScoreArgs, resolveScorePaths, (options) => runScore(options), SCORE_USAGE, "SP-2 채점 실패");
}
