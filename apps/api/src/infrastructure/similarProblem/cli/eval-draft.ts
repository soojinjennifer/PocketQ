import { parseArgs } from "node:util";
import { QUALITY_FLAGS, type QualityFlag } from "../normalizedItemSchema";
import { DEFAULT_DRAFT_SIZE, DEFAULT_POOL_SIZE, generateEvalDraft, type DraftResult } from "../evaluation/evalDraft";
import { renderLabelingSheet } from "../evaluation/labelingSheet";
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
  parseOutputEvalSet,
  parsePositiveInt,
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
 * SP-2 평가셋 초안 생성 CLI. 코퍼스(SP-1 JSONL)에서 쿼리를 층화 표본추출하고 후보 풀을 붙인다(라벨 없음).
 * 초안/시트에는 실제 문항 텍스트(시트)·itemId가 들어가므로 저장소 안에서는 `data/aihub/` 아래에만 쓸 수 있다.
 */
export const EVAL_DRAFT_USAGE =
  "사용법: pnpm -F api similar:eval-draft -- --corpus <normalized.jsonl> --out <draft.json> --seed <문자열> " +
  "[--size 100] [--pool-size 30] [--exclude-flags A,B] [--sheet <sheet.md>] [--eval-set-version <문자열>]";

export const SEED_REGEX = /^[A-Za-z0-9_-]{1,64}$/;

export interface EvalDraftCliOptions {
  corpus: string;
  out: string;
  sheet: string | null;
  seed: string;
  size: number;
  poolSize: number;
  excludeFlags: QualityFlag[];
  evalSetVersion: string;
}

export function parseEvalDraftArgs(argv: readonly string[]): ParseResult<EvalDraftCliOptions> {
  let values: {
    corpus?: string;
    out?: string;
    sheet?: string;
    seed?: string;
    size?: string;
    "pool-size"?: string;
    "exclude-flags"?: string;
    "eval-set-version"?: string;
  };
  try {
    ({ values } = parseArgs({
      args: stripLeadingDashDash(argv),
      options: {
        corpus: { type: "string" },
        out: { type: "string" },
        sheet: { type: "string" },
        seed: { type: "string" },
        size: { type: "string" },
        "pool-size": { type: "string" },
        "exclude-flags": { type: "string" },
        "eval-set-version": { type: "string" },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "인자 파싱 실패" };
  }
  const corpus = requireNonEmpty(values.corpus, "--corpus");
  if (typeof corpus !== "string") return { ok: false, ...corpus };
  const out = requireNonEmpty(values.out, "--out");
  if (typeof out !== "string") return { ok: false, ...out };
  if (values.seed === undefined || !SEED_REGEX.test(values.seed)) {
    return { ok: false, error: "--seed는 필수이며 영문/숫자/_/- 1~64자여야 합니다." };
  }
  if (values.sheet !== undefined && values.sheet.trim() === "") return { ok: false, error: "--sheet가 비어 있습니다." };
  const size = parsePositiveInt(values.size ?? String(DEFAULT_DRAFT_SIZE), "--size", 1, 1000);
  if (!size.ok) return size;
  const poolSize = parsePositiveInt(values["pool-size"] ?? String(DEFAULT_POOL_SIZE), "--pool-size", 3, 200);
  if (!poolSize.ok) return poolSize;
  const excludeFlags: QualityFlag[] = [];
  if (values["exclude-flags"] !== undefined) {
    for (const raw of values["exclude-flags"].split(",")) {
      const flag = QUALITY_FLAGS.find((candidate) => candidate === raw.trim());
      if (flag === undefined) return { ok: false, error: `--exclude-flags에 알 수 없는 플래그: ${raw.trim()}` };
      if (!excludeFlags.includes(flag)) excludeFlags.push(flag);
    }
  }
  const evalSetVersion = values["eval-set-version"] ?? `sp2-draft-${values.seed}`;
  if (evalSetVersion.trim() === "") return { ok: false, error: "--eval-set-version이 비어 있습니다." };
  return {
    ok: true,
    options: {
      corpus,
      out,
      sheet: values.sheet ?? null,
      seed: values.seed,
      size: size.value,
      poolSize: poolSize.value,
      excludeFlags,
      evalSetVersion,
    },
  };
}

export function resolveEvalDraftPaths(options: EvalDraftCliOptions, baseDir: string): EvalDraftCliOptions {
  return {
    ...options,
    corpus: resolveFromInitCwd(options.corpus, baseDir),
    out: resolveFromInitCwd(options.out, baseDir),
    sheet: options.sheet === null ? null : resolveFromInitCwd(options.sheet, baseDir),
  };
}

export interface RunEvalDraftResult {
  exitCode: number;
  draft: DraftResult | null;
}

export function runEvalDraft(
  options: EvalDraftCliOptions,
  log: Log = defaultLog,
  deps: { repoRoot?: string } = {},
): RunEvalDraftResult {
  logSourceHeader(log);
  try {
    assertSafeOutputPath(options.out, "--out", deps);
    if (options.sheet !== null) assertSafeOutputPath(options.sheet, "--sheet", deps);
    assertDistinctPaths([
      { label: "--corpus", path: options.corpus },
      { label: "--out", path: options.out },
      ...(options.sheet === null ? [] : [{ label: "--sheet", path: options.sheet }]),
    ]);
    const corpus = loadCorpus(options.corpus);
    if (corpus.items.length === 0) {
      log("[ERROR] EMPTY_CORPUS: 코퍼스에 문항이 없습니다.");
      return { exitCode: EXIT.VALIDATION_FAILED, draft: null };
    }
    const draft = generateEvalDraft(corpus, {
      seed: options.seed,
      size: options.size,
      poolSize: options.poolSize,
      excludeFlags: options.excludeFlags,
      evalSetVersion: options.evalSetVersion,
    });
    if (parseOutputEvalSet(draft.evalSet, log) === null) return { exitCode: EXIT.VALIDATION_FAILED, draft: null };
    const validation = validateEvalSet(draft.evalSet, corpus);
    if (!validation.ok) {
      for (const error of validation.errors) log(`[ERROR] ${error.code} queryId=${error.queryId ?? "-"} itemId=${error.itemId ?? "-"}`);
      return { exitCode: EXIT.VALIDATION_FAILED, draft: null };
    }
    writeTextFile(options.out, toPrettyJson(draft.evalSet));
    if (options.sheet !== null) writeTextFile(options.sheet, renderLabelingSheet(draft.evalSet, corpus, options.seed));

    const { summary } = draft;
    log(`corpus=${summary.corpusItems}, eligible=${summary.eligible}, excluded=${summary.excludedTotal}, selected=${summary.selected}`);
    log(`excludedByReason ${JSON.stringify(summary.excludedByReason)}`);
    for (const cell of summary.cells) log(`cell ${cell.cell}: available=${cell.available}, allocated=${cell.allocated}`);
    log(`uniqueFirstCodes=${summary.uniqueFirstCodes}, uniqueCodes=${summary.uniqueCodes}`);
    log(`poolSizeDistribution ${JSON.stringify(summary.poolSizeDistribution)}`);
    for (const warning of summary.warnings) log(`[WARN] ${warning}`);
    return { exitCode: EXIT.OK, draft };
  } catch (error) {
    return { exitCode: exitCodeForError(error, log), draft: null };
  }
}

if (isDirectExecution(import.meta.url)) {
  runCliMain(parseEvalDraftArgs, resolveEvalDraftPaths, (options) => runEvalDraft(options), EVAL_DRAFT_USAGE, "SP-2 초안 생성 실패");
}
