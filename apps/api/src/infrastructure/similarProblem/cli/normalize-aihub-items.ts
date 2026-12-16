import { mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { resolveRepoPath } from "../../curriculum/loadCurriculumSource";
import { loadAihubReferenceSource } from "../aihubReferenceSource";
import { applyLimit, compareCodeUnits, normalizeAihubItems, type LabelFileInput, type NormalizeReport } from "./normalizeAihubItems.core";

/**
 * 유사 문제 DB SP-1: AI Hub 라벨 JSON 디렉터리 → 정규화 JSONL + 검증 리포트.
 *
 * 데이터 안전 정책:
 * - 입력 디렉터리는 반드시 `--input`으로 명시한다. 기본값이 없고 `ProblemDB/`, `data/aihub/`를 자동으로 쓰지 않는다.
 * - 저장소 루트 또는 그 상위 디렉터리는 입력으로 거부한다(저장소 전체 스캔 방지).
 * - 심볼릭 링크는 따라가지 않고 건너뛴 개수만 센다. 하위 디렉터리는 `--recursive`일 때만 내려간다.
 * - 외부 AI API, DB, 네트워크에 접근하지 않는다(infrastructure/ai, openai, supabase, Repository import 금지).
 */
export const USAGE =
  "사용법: pnpm -F api similar:normalize -- --input <라벨 JSON 디렉터리> --out <출력.jsonl> " +
  "[--report <리포트.json>] [--limit N] [--recursive]";

export interface NormalizeCliOptions {
  input: string;
  out: string;
  report: string | null;
  limit: number | null;
  recursive: boolean;
}

export type ParseCliArgsResult = { ok: true; options: NormalizeCliOptions } | { ok: false; error: string };

export function parseCliArgs(argv: readonly string[]): ParseCliArgsResult {
  // pnpm 11은 `--` 구분자를 스크립트에 그대로 넘기므로 맨 앞의 단독 `--`를 제거한다.
  const args = argv[0] === "--" ? argv.slice(1) : [...argv];
  let values: { input?: string; out?: string; report?: string; limit?: string; recursive?: boolean };
  try {
    ({ values } = parseArgs({
      args,
      options: {
        input: { type: "string" },
        out: { type: "string" },
        report: { type: "string" },
        limit: { type: "string" },
        recursive: { type: "boolean", default: false },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "인자 파싱 실패" };
  }

  if (values.input === undefined || values.input.trim() === "") {
    return { ok: false, error: "--input은 필수입니다." };
  }
  if (values.out === undefined || values.out.trim() === "") {
    return { ok: false, error: "--out은 필수입니다." };
  }
  let limit: number | null = null;
  if (values.limit !== undefined) {
    if (!/^\d+$/.test(values.limit) || !Number.isSafeInteger(Number(values.limit)) || Number(values.limit) <= 0) {
      return { ok: false, error: "--limit은 양의 정수여야 합니다." };
    }
    limit = Number(values.limit);
  }
  return {
    ok: true,
    options: {
      input: values.input,
      out: values.out,
      report: values.report ?? null,
      limit,
      recursive: values.recursive ?? false,
    },
  };
}

/** 입력 경계 위반(존재하지 않음, 디렉터리 아님, 저장소 루트/상위 등). 종료 코드 1. */
export class InputBoundaryError extends Error {
  override name = "InputBoundaryError";
}

export interface LabelFileEntry {
  relativePath: string;
  absolutePath: string;
}

export interface ListLabelFilesResult {
  inputRealPath: string;
  files: LabelFileEntry[];
  skippedSymlinks: number;
}

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

export function listLabelFiles(
  inputDir: string,
  options: { recursive: boolean; repoRoot?: string },
): ListLabelFilesResult {
  let inputRealPath: string;
  try {
    inputRealPath = realpathSync(path.resolve(inputDir));
  } catch {
    throw new InputBoundaryError(`입력 디렉터리가 존재하지 않습니다: ${inputDir}`);
  }
  if (!statSync(inputRealPath).isDirectory()) {
    throw new InputBoundaryError(`입력 경로가 디렉터리가 아닙니다: ${inputDir}`);
  }
  const repoRoot = realpathSync(options.repoRoot ?? resolveRepoPath("."));
  if (inputRealPath === repoRoot || isInside(inputRealPath, repoRoot)) {
    throw new InputBoundaryError("저장소 루트 또는 그 상위 디렉터리는 입력으로 쓸 수 없습니다. 라벨 JSON 디렉터리를 지정하세요.");
  }

  const files: LabelFileEntry[] = [];
  let skippedSymlinks = 0;

  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const absolutePath = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        skippedSymlinks += 1;
        continue;
      }
      if (entry.isDirectory()) {
        if (options.recursive) walk(absolutePath);
        continue;
      }
      if (!entry.isFile() || !/\.json$/i.test(entry.name)) {
        continue;
      }
      if (!isInside(inputRealPath, realpathSync(absolutePath))) {
        skippedSymlinks += 1;
        continue;
      }
      files.push({
        relativePath: path.relative(inputRealPath, absolutePath).split(path.sep).join("/").normalize("NFC"),
        absolutePath,
      });
    }
  };
  walk(inputRealPath);

  files.sort((a, b) => compareCodeUnits(a.relativePath, b.relativePath));
  return { inputRealPath, files, skippedSymlinks };
}

export interface RunNormalizeResult {
  exitCode: number;
  report: NormalizeReport | null;
}

export function runNormalize(
  options: NormalizeCliOptions,
  log: (message: string) => void = (message) => console.log(message),
): RunNormalizeResult {
  const source = loadAihubReferenceSource();
  log(
    `source usage_mode=${source.usageMode}, license=${source.licenseVerified ? "VERIFIED" : "UNVERIFIED"} (${source.name})`,
  );

  let listed: ListLabelFilesResult;
  try {
    listed = listLabelFiles(options.input, { recursive: options.recursive });
  } catch (error) {
    if (error instanceof InputBoundaryError) {
      log(`[ERROR] ${error.message}`);
      return { exitCode: 1, report: null };
    }
    throw error;
  }

  const selected = applyLimit(listed.files, options.limit);
  const inputs: LabelFileInput[] = [];
  const readFailures: string[] = [];
  for (const file of selected) {
    try {
      inputs.push({ relativePath: file.relativePath, rawText: readFileSync(file.absolutePath, "utf-8") });
    } catch {
      readFailures.push(file.relativePath);
    }
  }

  const finalResult = normalizeAihubItems(inputs, { skippedSymlinks: listed.skippedSymlinks, readFailures });

  const outPath = path.resolve(options.out);
  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, finalResult.jsonl, "utf-8");
  if (options.report !== null) {
    const reportPath = path.resolve(options.report);
    mkdirSync(path.dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, finalResult.reportJson, "utf-8");
  }

  log(`records=${finalResult.report.totals.normalized}, failed=${finalResult.report.totals.failed}`);
  log(finalResult.reportJson.trimEnd());
  return { exitCode: 0, report: finalResult.report };
}

/** 상대경로 인자를 baseDir 기준 절대경로로 바꾼다(절대경로는 그대로). */
export function resolveCliPaths(options: NormalizeCliOptions, baseDir: string): NormalizeCliOptions {
  return {
    ...options,
    input: path.resolve(baseDir, options.input),
    out: path.resolve(baseDir, options.out),
    report: options.report === null ? null : path.resolve(baseDir, options.report),
  };
}

function main(): void {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (!parsed.ok) {
    console.error(`[ERROR] ${parsed.error}`);
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  // `pnpm -F api ...`는 스크립트를 apps/api에서 실행하므로, 상대경로는 사용자가 명령을 친 디렉터리
  // (pnpm이 INIT_CWD로 넘겨줌) 기준으로 해석한다. tsx로 직접 실행하면 INIT_CWD가 없어 cwd 기준.
  const { exitCode } = runNormalize(resolveCliPaths(parsed.options, process.env.INIT_CWD ?? process.cwd()));
  process.exitCode = exitCode;
}

const isDirectExecution =
  process.argv[1] !== undefined && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

if (isDirectExecution) {
  try {
    main();
  } catch (error: unknown) {
    console.error("SP-1 정규화 실패", error);
    process.exitCode = 1;
  }
}
