import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveRepoPath } from "../../curriculum/loadCurriculumSource";
import { InputBoundaryError, listLabelFiles, parseCliArgs, resolveCliPaths, runNormalize } from "./normalize-aihub-items";

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = path.resolve(CURRENT_DIR, "../__fixtures__/aihub-synthetic");
const SIMILAR_PROBLEM_DIR = path.resolve(CURRENT_DIR, "..");

const silent = (): void => undefined;

describe("parseCliArgs", () => {
  it("pnpm이 넘기는 맨 앞 단독 --를 제거한다", () => {
    expect(parseCliArgs(["--", "--input", "in", "--out", "out.jsonl"])).toEqual({
      ok: true,
      options: { input: "in", out: "out.jsonl", report: null, limit: null, recursive: false },
    });
  });

  it("선택 인자를 파싱한다", () => {
    expect(parseCliArgs(["--input", "in", "--out", "o", "--report", "r.json", "--limit", "5", "--recursive"])).toEqual({
      ok: true,
      options: { input: "in", out: "o", report: "r.json", limit: 5, recursive: true },
    });
  });

  it.each([
    [[]],
    [["--input", "in"]],
    [["--out", "o"]],
    [["--input", "", "--out", "o"]],
  ])("필수 인자 누락은 오류: %j", (argv) => {
    expect(parseCliArgs(argv).ok).toBe(false);
  });

  it.each(["0", "-1", "1.5", "abc", "99999999999999999999"])("잘못된 --limit %s는 오류", (limit) => {
    expect(parseCliArgs(["--input", "in", "--out", "o", "--limit", limit]).ok).toBe(false);
  });

  it("알 수 없는 옵션/위치 인자는 오류", () => {
    expect(parseCliArgs(["--input", "in", "--out", "o", "--embed"]).ok).toBe(false);
    expect(parseCliArgs(["--input", "in", "--out", "o", "extra"]).ok).toBe(false);
  });
});

describe("resolveCliPaths", () => {
  it("상대경로는 호출 디렉터리 기준으로, 절대경로는 그대로", () => {
    expect(
      resolveCliPaths({ input: "labels", out: "/abs/o.jsonl", report: "r/report.json", limit: null, recursive: false }, "/work"),
    ).toEqual({ input: "/work/labels", out: "/abs/o.jsonl", report: "/work/r/report.json", limit: null, recursive: false });
    expect(resolveCliPaths({ input: "i", out: "o", report: null, limit: 3, recursive: true }, "/w").report).toBeNull();
  });
});

describe("listLabelFiles", () => {
  let tempRoot: string;

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), "sp1-cli-test-"));
  });
  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it("기본은 최상위 .json 파일만, --recursive면 하위 디렉터리까지", () => {
    const flat = listLabelFiles(FIXTURE_DIR, { recursive: false });
    expect(flat.files.map((f) => f.relativePath)).toEqual([
      "answer-image-and-solution-image.json",
      "answer-text-only.json",
      "clean-multiple-choice.json",
      "clean-subjective.json",
      "malformed-truncated.json",
      "schema-invalid.json",
    ]);
    const deep = listLabelFiles(FIXTURE_DIR, { recursive: true });
    expect(deep.files.map((f) => f.relativePath)).toContain("nested/deeper/nested-item.json");
    expect(deep.files).toHaveLength(7);
  });

  it(".json 이외 파일은 무시하고 대소문자 무관하게 .JSON은 포함한다", () => {
    const input = path.join(tempRoot, "in");
    mkdirSync(input);
    writeFileSync(path.join(input, "a.JSON"), "{}");
    writeFileSync(path.join(input, "b.txt"), "x");
    expect(listLabelFiles(input, { recursive: false }).files.map((f) => f.relativePath)).toEqual(["a.JSON"]);
  });

  it("심볼릭 링크(파일/디렉터리, 입력 밖을 가리키는 것 포함)는 따라가지 않고 개수만 센다", () => {
    const input = path.join(tempRoot, "in");
    const outside = path.join(tempRoot, "outside");
    mkdirSync(input);
    mkdirSync(outside);
    writeFileSync(path.join(outside, "secret.json"), "{}");
    writeFileSync(path.join(input, "real.json"), "{}");
    symlinkSync(path.join(outside, "secret.json"), path.join(input, "link.json"));
    symlinkSync(outside, path.join(input, "linkdir"));
    const result = listLabelFiles(input, { recursive: true });
    expect(result.files.map((f) => f.relativePath)).toEqual(["real.json"]);
    expect(result.skippedSymlinks).toBe(2);
  });

  it("존재하지 않거나 디렉터리가 아닌 입력은 경계 오류", () => {
    expect(() => listLabelFiles(path.join(tempRoot, "missing"), { recursive: false })).toThrow(InputBoundaryError);
    const filePath = path.join(tempRoot, "file.json");
    writeFileSync(filePath, "{}");
    expect(() => listLabelFiles(filePath, { recursive: false })).toThrow(InputBoundaryError);
  });

  it("저장소 루트와 그 상위 디렉터리는 거부한다", () => {
    expect(() => listLabelFiles(resolveRepoPath("."), { recursive: false })).toThrow(InputBoundaryError);
    expect(() => listLabelFiles(path.dirname(resolveRepoPath(".")), { recursive: false })).toThrow(InputBoundaryError);
    const fakeRepo = path.join(tempRoot, "parent", "repo");
    mkdirSync(fakeRepo, { recursive: true });
    expect(() => listLabelFiles(fakeRepo, { recursive: false, repoRoot: fakeRepo })).toThrow(InputBoundaryError);
    expect(() => listLabelFiles(path.join(tempRoot, "parent"), { recursive: false, repoRoot: fakeRepo })).toThrow(
      InputBoundaryError,
    );
  });
});

describe("runNormalize", () => {
  let tempRoot: string;

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), "sp1-run-test-"));
  });
  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it("두 번 실행해도 JSONL/리포트가 바이트 단위로 같고, 부모 디렉터리를 만든다", () => {
    const outputs: string[][] = [];
    for (const run of ["first", "second"]) {
      const out = path.join(tempRoot, run, "nested", "items.jsonl");
      const report = path.join(tempRoot, run, "report", "report.json");
      const result = runNormalize({ input: FIXTURE_DIR, out, report, limit: null, recursive: true }, silent);
      expect(result.exitCode).toBe(0);
      outputs.push([readFileSync(out, "utf-8"), readFileSync(report, "utf-8")]);
    }
    expect(outputs[1]).toEqual(outputs[0]);
    const [jsonl, reportJson] = outputs[0]!;
    expect(jsonl!.endsWith("\n")).toBe(true);
    expect(jsonl!.trimEnd().split("\n")).toHaveLength(5);
    expect(reportJson).not.toContain(tempRoot);
    expect(reportJson).not.toContain("합성 문항");
    const report = JSON.parse(reportJson!) as { totals: { files: number; failed: number } };
    expect(report.totals).toMatchObject({ files: 7, failed: 2 });
  });

  it("헤더에 사용 등급/라이선스 상태를 출력한다", () => {
    const lines: string[] = [];
    runNormalize(
      { input: FIXTURE_DIR, out: path.join(tempRoot, "o.jsonl"), report: null, limit: null, recursive: false },
      (message) => lines.push(message),
    );
    expect(lines[0]).toMatch(/^source usage_mode=REFERENCE_ONLY, license=UNVERIFIED/);
  });

  it("--limit은 정렬된 파일 앞 N개에만 적용된다", () => {
    const out = path.join(tempRoot, "o.jsonl");
    const result = runNormalize({ input: FIXTURE_DIR, out, report: null, limit: 2, recursive: false }, silent);
    expect(result.report?.totals.files).toBe(2);
    const sourceFiles = readFileSync(out, "utf-8")
      .trimEnd()
      .split("\n")
      .map((line) => (JSON.parse(line) as { sourceFile: string }).sourceFile)
      .sort();
    expect(sourceFiles).toEqual(["answer-image-and-solution-image.json", "answer-text-only.json"]);
  });

  it("경계 오류면 종료 코드 1이고 출력 파일을 만들지 않는다", () => {
    const out = path.join(tempRoot, "never", "o.jsonl");
    const result = runNormalize({ input: resolveRepoPath("."), out, report: null, limit: null, recursive: false }, silent);
    expect(result.exitCode).toBe(1);
    expect(readdirSync(tempRoot)).toEqual([]);
  });
});

describe("정적 가드", () => {
  it("SP-1 소스는 외부 AI/DB 모듈을 import하지 않는다", () => {
    const sources = [
      ...readdirSync(SIMILAR_PROBLEM_DIR).map((name) => path.join(SIMILAR_PROBLEM_DIR, name)),
      ...readdirSync(CURRENT_DIR).map((name) => path.join(CURRENT_DIR, name)),
    ].filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"));
    expect(sources.length).toBeGreaterThanOrEqual(8);
    const forbidden = /(?:from|import)\s*\(?\s*["'][^"']*(?:infrastructure\/ai|\/ai\/|\.\.\/ai["']|openai|supabase|Repository)[^"']*["']/i;
    for (const sample of [
      'import { x } from "../../ai/adapter";',
      'import OpenAI from "openai";',
      'import { createClient } from "@supabase/supabase-js";',
      'import { curriculumRepository } from "../curriculum/curriculumRepository";',
    ]) {
      expect(forbidden.test(sample)).toBe(true);
    }
    for (const file of sources) {
      const content = readFileSync(file, "utf-8");
      expect({ file, hit: forbidden.test(content) }).toEqual({ file, hit: false });
    }
  });
});
