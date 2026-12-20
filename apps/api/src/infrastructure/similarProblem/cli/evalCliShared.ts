import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { z } from "zod";
import { resolveRepoPath } from "../../curriculum/loadCurriculumSource";
import { loadAihubReferenceSource } from "../aihubReferenceSource";
import { compareCodeUnits } from "./normalizeAihubItems.core";
import { formatZodIssue, parseNormalizedJsonl, type Corpus } from "../evaluation/corpus";
import { evalSetSchema, type EvalSet } from "../evaluation/evalSetSchema";
import type { EvalSetValidationReport } from "../evaluation/validateEvalSet";

/**
 * SP-2 CLI 공통 도구(`similar:eval-draft|eval-validate|baseline|score`).
 *
 * 종료 코드: 0 성공 / 1 인자·경로 오류(출력 경계 위반 포함) / 2 입력 읽기·JSON·스키마 오류 / 3 검증 오류.
 * 오류 메시지에는 경로·코드만 쓰고 문항 텍스트는 쓰지 않는다.
 */
export const EXIT = { OK: 0, USAGE: 1, INPUT_INVALID: 2, VALIDATION_FAILED: 3 } as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export type Log = (message: string) => void;
export const defaultLog: Log = (message) => console.log(message);

/** 인자·경로 오류(종료 코드 1). */
export class CliUsageError extends Error {
  override name = "CliUsageError";
}
/** 입력 읽기·JSON·스키마 오류(종료 코드 2). */
export class CliInputError extends Error {
  override name = "CliInputError";
}

/** pnpm 11은 `--` 구분자를 스크립트에 그대로 넘기므로 맨 앞의 단독 `--`를 제거한다. */
export function stripLeadingDashDash(argv: readonly string[]): string[] {
  return argv[0] === "--" ? argv.slice(1) : [...argv];
}

export type ParseIntResult = { ok: true; value: number } | { ok: false; error: string };

export function parsePositiveInt(raw: string, name: string, min: number, max: number): ParseIntResult {
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
    return { ok: false, error: `${name}은(는) 정수여야 합니다.` };
  }
  const value = Number(raw);
  if (value < min || value > max) {
    return { ok: false, error: `${name}은(는) ${min}~${max} 범위여야 합니다.` };
  }
  return { ok: true, value };
}

export function requireNonEmpty(value: string | undefined, name: string): string | { error: string } {
  if (value === undefined || value.trim() === "") return { error: `${name}은(는) 필수입니다.` };
  return value;
}

/** 상대경로는 baseDir(INIT_CWD ?? cwd) 기준 절대경로로, 절대경로는 그대로. */
export function resolveFromInitCwd(filePath: string, baseDir: string): string {
  return path.resolve(baseDir, filePath);
}

export function cliBaseDir(): string {
  return process.env.INIT_CWD ?? process.cwd();
}

/** 정규 파일만 읽는다. 없거나 정규 파일이 아니면 CliUsageError(1), 읽기 실패는 CliInputError(2). */
export function readRegularFile(absolutePath: string, label: string): string {
  let isFile: boolean;
  try {
    isFile = statSync(absolutePath).isFile();
  } catch {
    throw new CliUsageError(`${label} 파일이 존재하지 않습니다: ${absolutePath}`);
  }
  if (!isFile) throw new CliUsageError(`${label} 경로가 정규 파일이 아닙니다: ${absolutePath}`);
  try {
    return readFileSync(absolutePath, "utf-8");
  } catch {
    throw new CliInputError(`${label} 파일을 읽을 수 없습니다: ${absolutePath}`);
  }
}

function isInsideOrEqual(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function isStrictlyInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

/** 존재하는 가장 가까운 조상의 realpath에 나머지 경로를 붙여 실제 위치를 계산한다. */
export function resolveRealOutputPath(absolutePath: string): string {
  const pending: string[] = [];
  let current = path.resolve(absolutePath);
  while (!existsSync(current)) {
    const parent = path.dirname(current);
    pending.unshift(path.basename(current));
    if (parent === current) break;
    current = parent;
  }
  return path.join(realpathSync(current), ...pending);
}

/**
 * 출력 경로 자체가 심볼릭 링크(깨진 링크 포함)이거나, 아직 없는 중간 경로 요소가 깨진 심볼릭 링크면 거부한다(LOW-1).
 * 살아 있는 중간 디렉터리 링크(예: macOS `/var` → `/private/var`)는 허용하고 realpath 경계 판단에 맡긴다.
 */
function assertNoSymlinkHazard(absolutePath: string, label: string): void {
  const resolved = path.resolve(absolutePath);
  if (lstatSync(resolved, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new CliUsageError(`${label}: 출력 경로가 심볼릭 링크입니다(깨진 링크 포함): ${absolutePath}`);
  }
  let current = path.dirname(resolved);
  while (!existsSync(current)) {
    if (lstatSync(current, { throwIfNoEntry: false }) !== undefined) {
      throw new CliUsageError(`${label}: 출력 경로 중간에 깨진 심볼릭 링크가 있습니다: ${absolutePath}`);
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

/**
 * 출력 경계: 출력 위치가 저장소 안이면 반드시 `<repo>/data/aihub/` 아래(git 무시)여야 한다.
 * 저장소 밖(예: os.tmpdir())은 허용한다. 이미 있는 경로가 정규 파일이 아니면 거부한다.
 * 저장소 안팎과 무관하게 최종 경로가 심볼릭 링크(깨진 링크 포함)면 거부한다. 위반 시 CliUsageError(1).
 */
export function assertSafeOutputPath(absolutePath: string, label: string, options: { repoRoot?: string } = {}): void {
  assertNoSymlinkHazard(absolutePath, label);
  const real = resolveRealOutputPath(absolutePath);
  const repoRoot = realpathSync(options.repoRoot ?? resolveRepoPath("."));
  if (isInsideOrEqual(repoRoot, real)) {
    const allowedRoot = resolveRealOutputPath(path.join(repoRoot, "data", "aihub"));
    if (!isStrictlyInside(allowedRoot, real)) {
      throw new CliUsageError(`${label}: 저장소 안의 출력은 data/aihub/ 아래만 허용됩니다: ${absolutePath}`);
    }
  }
  if (existsSync(absolutePath) && !statSync(absolutePath).isFile()) {
    throw new CliUsageError(`${label}: 출력 경로가 정규 파일이 아닙니다: ${absolutePath}`);
  }
}

/** 입력·출력 경로가 서로 겹치지 않는지(입력 덮어쓰기 방지). */
export function assertDistinctPaths(entries: readonly { label: string; path: string }[]): void {
  const seen = new Map<string, string>();
  for (const entry of entries) {
    const real = resolveRealOutputPath(entry.path);
    const previous = seen.get(real);
    if (previous !== undefined) {
      throw new CliUsageError(`${previous}와(과) ${entry.label}이(가) 같은 파일입니다: ${entry.path}`);
    }
    seen.set(real, entry.label);
  }
}

export function writeTextFile(absolutePath: string, content: string): void {
  mkdirSync(path.dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, content, "utf-8");
}

export function toPrettyJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

const MAX_REPORTED_ISSUES = 20;

/** JSON 파일을 읽어 스키마로 검증한다. 실패하면 CliInputError(경로·코드만). */
export function readJsonFile<S extends z.ZodType>(absolutePath: string, label: string, schema: S): z.infer<S> {
  const text = readRegularFile(absolutePath, label);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new CliInputError(`${label}: JSON_PARSE_ERROR`);
  }
  const result = schema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues.slice(0, MAX_REPORTED_ISSUES).map((issue) => `SCHEMA_INVALID: ${formatZodIssue(issue)}`);
    throw new CliInputError(`${label}: ${issues.join("; ")}`);
  }
  return result.data;
}

/**
 * 쓰기 직전 출력 평가셋을 `evalSetSchema`로 다시 검사한다(LOW-2). 실패하면 경로·코드만 로그하고 null.
 */
export function parseOutputEvalSet(evalSet: unknown, log: Log): EvalSet | null {
  const result = evalSetSchema.safeParse(evalSet);
  if (result.success) return result.data;
  for (const issue of result.error.issues.slice(0, MAX_REPORTED_ISSUES)) {
    log(`[ERROR] OUTPUT_SCHEMA_INVALID: ${formatZodIssue(issue)}`);
  }
  return null;
}

/** 코퍼스(SP-1 정규화 JSONL)를 읽는다. 줄 오류가 하나라도 있으면 CliInputError(줄 번호·사유만). */
export function loadCorpus(absolutePath: string): Corpus {
  const corpus = parseNormalizedJsonl(readRegularFile(absolutePath, "--corpus"));
  if (corpus.errors.length > 0) {
    const shown = corpus.errors.slice(0, MAX_REPORTED_ISSUES).map((error) => `line ${error.line}: ${error.reason}`);
    const more = corpus.errors.length > shown.length ? ` (외 ${corpus.errors.length - shown.length}건)` : "";
    throw new CliInputError(`--corpus: ${corpus.errors.length}개 줄 오류: ${shown.join("; ")}${more}`);
  }
  return corpus;
}

export function logSourceHeader(log: Log): void {
  const source = loadAihubReferenceSource();
  log(
    `source usage_mode=${source.usageMode}, license=${source.licenseVerified ? "VERIFIED" : "UNVERIFIED"} (${source.name})`,
  );
}

/** CliUsageError/CliInputError를 종료 코드로 바꾼다. 그 밖의 오류는 다시 던진다. */
export function exitCodeForError(error: unknown, log: Log): ExitCode {
  if (error instanceof CliUsageError) {
    log(`[ERROR] ${error.message}`);
    return EXIT.USAGE;
  }
  if (error instanceof CliInputError) {
    log(`[ERROR] ${error.message}`);
    return EXIT.INPUT_INVALID;
  }
  throw error;
}

export type ParseResult<O> = { ok: true; options: O } | { ok: false; error: string };

/** 이 모듈이 `tsx <file>`로 직접 실행되었는지(테스트 import 시에는 false). */
export function isDirectExecution(importMetaUrl: string): boolean {
  return process.argv[1] !== undefined && fileURLToPath(importMetaUrl) === path.resolve(process.argv[1]);
}

/** 얇은 CLI 진입점: 인자 파싱 → (경로 해석) → 실행 → process.exitCode. */
export function runCliMain<O>(
  parse: (argv: readonly string[]) => ParseResult<O>,
  resolvePaths: (options: O, baseDir: string) => O,
  run: (options: O) => { exitCode: number },
  usage: string,
  failureLabel: string,
): void {
  try {
    const parsed = parse(process.argv.slice(2));
    if (!parsed.ok) {
      console.error(`[ERROR] ${parsed.error}`);
      console.error(usage);
      process.exitCode = EXIT.USAGE;
      return;
    }
    process.exitCode = run(resolvePaths(parsed.options, cliBaseDir())).exitCode;
  } catch (error: unknown) {
    console.error(failureLabel, error instanceof Error ? error.name : "unknown error");
    process.exitCode = EXIT.USAGE;
  }
}

const MAX_LOGGED_ISSUES = 50;

export function logValidationSummary(report: EvalSetValidationReport, log: Log): void {
  log(
    `queries=${report.counts.queries}, labeled=${report.counts.labeledQueries}, unlabeled=${report.counts.unlabeledQueries}, ` +
      `labels=${report.counts.labels}, errors=${report.errors.length}, warnings=${report.warnings.length}`,
  );
  for (const error of report.errors.slice(0, MAX_LOGGED_ISSUES)) {
    log(`[ERROR] ${error.code} queryId=${error.queryId ?? "-"} itemId=${error.itemId ?? "-"}`);
  }
  if (report.errors.length > MAX_LOGGED_ISSUES) log(`[ERROR] ... 외 ${report.errors.length - MAX_LOGGED_ISSUES}건`);
  const warningCounts = new Map<string, number>();
  for (const warning of report.warnings) warningCounts.set(warning.code, (warningCounts.get(warning.code) ?? 0) + 1);
  for (const [code, count] of [...warningCounts.entries()].sort(([a], [b]) => compareCodeUnits(a, b))) {
    log(`[WARN] ${code} x${count}`);
  }
  log(`labeledQueriesWithoutRel2=${report.labeledQueriesWithoutRel2.length}`);
  log(`labeledQueriesNotCoveringPool=${report.labeledQueriesNotCoveringPool.length}`);
}
