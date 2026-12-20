import { parseArgs } from "node:util";
import { evalSetSchema } from "../evaluation/evalSetSchema";
import { loadLabelingPageAssets, renderLabelingHtml } from "../evaluation/labelingHtml";
import { buildLabelingPageData } from "../evaluation/labelingPageData";
import { validateEvalSet } from "../evaluation/validateEvalSet";
import { SEED_REGEX } from "./eval-draft";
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
  writeTextFile,
  type Log,
  type ParseResult,
} from "./evalCliShared";

/**
 * SP-2.1 라벨링 HTML 생성 CLI. 평가셋 초안 + 코퍼스로 자체 완결 단일 HTML 라벨링 페이지를 만든다.
 * 페이지에는 실제 문항 텍스트가 들어가므로 저장소 안에서는 `data/aihub/` 아래에만 쓸 수 있다.
 * 후보 순서 시드: `--seed` → 초안의 `generator.seed` → 없으면 종료 코드 1.
 *
 * tsx 전용: 페이지 JS/CSS(`evaluation/labelingPage/`)를 소스 위치에서 읽으므로 dist 빌드로는 실행하지 않는다
 * (다른 similar CLI와 마찬가지로 `pnpm -F api similar:label-html`로만 실행).
 */
export const LABEL_HTML_USAGE =
  "사용법: pnpm -F api similar:label-html -- --eval-set <draft.json> --corpus <normalized.jsonl> --out <labeling.html> [--seed <문자열>]";

export interface LabelHtmlCliOptions {
  evalSet: string;
  corpus: string;
  out: string;
  seed: string | null;
}

export function parseLabelHtmlArgs(argv: readonly string[]): ParseResult<LabelHtmlCliOptions> {
  let values: { "eval-set"?: string; corpus?: string; out?: string; seed?: string };
  try {
    ({ values } = parseArgs({
      args: stripLeadingDashDash(argv),
      options: { "eval-set": { type: "string" }, corpus: { type: "string" }, out: { type: "string" }, seed: { type: "string" } },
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
  const out = requireNonEmpty(values.out, "--out");
  if (typeof out !== "string") return { ok: false, ...out };
  if (values.seed !== undefined && !SEED_REGEX.test(values.seed)) {
    return { ok: false, error: "--seed는 영문/숫자/_/- 1~64자여야 합니다." };
  }
  return { ok: true, options: { evalSet, corpus, out, seed: values.seed ?? null } };
}

export function resolveLabelHtmlPaths(options: LabelHtmlCliOptions, baseDir: string): LabelHtmlCliOptions {
  return {
    ...options,
    evalSet: resolveFromInitCwd(options.evalSet, baseDir),
    corpus: resolveFromInitCwd(options.corpus, baseDir),
    out: resolveFromInitCwd(options.out, baseDir),
  };
}

export interface RunLabelHtmlResult {
  exitCode: number;
  bytes: number | null;
}

export function runLabelHtml(options: LabelHtmlCliOptions, log: Log = defaultLog, deps: { repoRoot?: string } = {}): RunLabelHtmlResult {
  logSourceHeader(log);
  try {
    assertSafeOutputPath(options.out, "--out", deps);
    assertDistinctPaths([
      { label: "--eval-set", path: options.evalSet },
      { label: "--corpus", path: options.corpus },
      { label: "--out", path: options.out },
    ]);
    const corpus = loadCorpus(options.corpus);
    const evalSet = readJsonFile(options.evalSet, "--eval-set", evalSetSchema);
    const draftSeed = evalSet.generator?.seed ?? null;
    const seed = options.seed ?? draftSeed;
    if (seed === null) {
      log("[ERROR] SEED_REQUIRED: 초안에 generator.seed가 없으므로 --seed가 필요합니다.");
      return { exitCode: EXIT.USAGE, bytes: null };
    }
    if (draftSeed !== null && seed !== draftSeed) log("[WARN] SEED_OVERRIDE: --seed가 초안의 generator.seed와 다릅니다(후보 순서가 SP-2 시트와 다름).");
    const validation = validateEvalSet(evalSet, corpus);
    if (!validation.ok) {
      logValidationSummary(validation, log);
      return { exitCode: EXIT.VALIDATION_FAILED, bytes: null };
    }
    const data = buildLabelingPageData(evalSet, corpus, seed);
    const html = renderLabelingHtml(data, loadLabelingPageAssets());
    writeTextFile(options.out, html);
    const bytes = Buffer.byteLength(html, "utf-8");
    const candidates = data.queries.reduce((sum, query) => sum + query.candidateItemIds.length, 0);
    const emptyPoolQueries = data.queries.filter((query) => query.candidateItemIds.length === 0).length;
    log(`queries=${data.queries.length} candidates=${candidates} items=${data.items.length} emptyPoolQueries=${emptyPoolQueries} bytes=${bytes}`);
    log(`evalSetVersion=${data.evalSetVersion} acceptedPreviousVersions=${data.acceptedPreviousVersions.length === 0 ? "-" : data.acceptedPreviousVersions.join(",")}`);
    return { exitCode: EXIT.OK, bytes };
  } catch (error) {
    return { exitCode: exitCodeForError(error, log), bytes: null };
  }
}

if (isDirectExecution(import.meta.url)) {
  runCliMain(parseLabelHtmlArgs, resolveLabelHtmlPaths, (options) => runLabelHtml(options), LABEL_HTML_USAGE, "SP-2.1 라벨링 HTML 생성 실패");
}
