import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { resolveRepoPath } from "../../curriculum/loadCurriculumSource";
import {
  CliInputError,
  CliUsageError,
  EXIT,
  assertDistinctPaths,
  assertSafeOutputPath,
  exitCodeForError,
  loadCorpus,
  parseOutputEvalSet,
  parsePositiveInt,
  readJsonFile,
  readRegularFile,
  resolveFromInitCwd,
  stripLeadingDashDash,
  toPrettyJson,
  writeTextFile,
} from "./evalCliShared";

describe("인자 도구", () => {
  it("맨 앞 단독 --만 제거한다", () => {
    expect(stripLeadingDashDash(["--", "--a", "--"])).toEqual(["--a", "--"]);
    expect(stripLeadingDashDash(["--a"])).toEqual(["--a"]);
  });

  it("parsePositiveInt 범위/형식", () => {
    expect(parsePositiveInt("30", "--x", 3, 200)).toEqual({ ok: true, value: 30 });
    for (const raw of ["2", "201", "-1", "1.5", "abc", "", "99999999999999999999"]) {
      expect(parsePositiveInt(raw, "--x", 3, 200).ok).toBe(false);
    }
  });

  it("상대경로는 기준 디렉터리 기준, 절대경로는 그대로", () => {
    expect(resolveFromInitCwd("data/a.json", "/work")).toBe("/work/data/a.json");
    expect(resolveFromInitCwd("/abs/a.json", "/work")).toBe("/abs/a.json");
  });

  it("toPrettyJson은 2칸 들여쓰기 + 개행", () => {
    expect(toPrettyJson({ a: 1 })).toBe('{\n  "a": 1\n}\n');
  });

  it("exitCodeForError: 1/2, 그 밖의 오류는 다시 던진다", () => {
    const lines: string[] = [];
    expect(exitCodeForError(new CliUsageError("u"), (m) => lines.push(m))).toBe(EXIT.USAGE);
    expect(exitCodeForError(new CliInputError("i"), (m) => lines.push(m))).toBe(EXIT.INPUT_INVALID);
    expect(lines).toEqual(["[ERROR] u", "[ERROR] i"]);
    expect(() => exitCodeForError(new Error("x"), () => undefined)).toThrow("x");
  });
});

describe("파일 경계", () => {
  let tempRoot: string;
  let fakeRepo: string;

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), "sp2-shared-test-"));
    fakeRepo = path.join(tempRoot, "repo");
    mkdirSync(fakeRepo);
  });
  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it("readRegularFile: 없음/디렉터리는 CliUsageError", () => {
    expect(() => readRegularFile(path.join(tempRoot, "missing.json"), "--x")).toThrow(CliUsageError);
    expect(() => readRegularFile(tempRoot, "--x")).toThrow(CliUsageError);
    writeFileSync(path.join(tempRoot, "a.txt"), "hi");
    expect(readRegularFile(path.join(tempRoot, "a.txt"), "--x")).toBe("hi");
  });

  it("readJsonFile: JSON/스키마 오류는 CliInputError(경로·코드만)", () => {
    const file = path.join(tempRoot, "a.json");
    writeFileSync(file, "{bad");
    expect(() => readJsonFile(file, "--x", z.object({ a: z.number() }))).toThrow(/JSON_PARSE_ERROR/);
    writeFileSync(file, '{"a":"합성 문항 텍스트"}');
    let message = "";
    try {
      readJsonFile(file, "--x", z.object({ a: z.number() }));
    } catch (error) {
      expect(error).toBeInstanceOf(CliInputError);
      message = error instanceof Error ? error.message : "";
    }
    expect(message).toBe("--x: SCHEMA_INVALID: a (invalid_type)");
    writeFileSync(file, '{"a":1}');
    expect(readJsonFile(file, "--x", z.object({ a: z.number() }))).toEqual({ a: 1 });
  });

  it("loadCorpus: 줄 오류는 CliInputError(줄 번호·사유만)", () => {
    const file = path.join(tempRoot, "c.jsonl");
    writeFileSync(file, '{"itemId":"합성 문항"}\n{bad\n');
    expect(() => loadCorpus(file)).toThrow(/line 1: SCHEMA_INVALID.*line 2: JSON_PARSE_ERROR/);
    try {
      loadCorpus(file);
    } catch (error) {
      expect(error instanceof Error ? error.message : "").not.toContain("합성");
    }
  });

  it("assertSafeOutputPath: 저장소 안은 data/aihub/ 아래만, 저장소 밖은 허용", () => {
    const options = { repoRoot: fakeRepo };
    expect(() => assertSafeOutputPath(path.join(fakeRepo, "out.json"), "--out", options)).toThrow(CliUsageError);
    expect(() => assertSafeOutputPath(path.join(fakeRepo, "data", "out.json"), "--out", options)).toThrow(CliUsageError);
    expect(() => assertSafeOutputPath(path.join(fakeRepo, "data", "aihub"), "--out", options)).toThrow(CliUsageError);
    expect(() => assertSafeOutputPath(path.join(fakeRepo, "data", "aihubx", "o.json"), "--out", options)).toThrow(CliUsageError);
    expect(() => assertSafeOutputPath(path.join(fakeRepo, "data", "aihub", "..", "o.json"), "--out", options)).toThrow(CliUsageError);
    expect(() => assertSafeOutputPath(path.join(fakeRepo, "data", "aihub", "71859", "eval", "o.json"), "--out", options)).not.toThrow();
    expect(() => assertSafeOutputPath(path.join(tempRoot, "outside", "o.json"), "--out", options)).not.toThrow();
    expect(readdirSync(fakeRepo)).toEqual([]);
  });

  it("assertSafeOutputPath: 저장소 안을 가리키는 심볼릭 링크를 거친 출력도 실제 위치(realpath)로 판단", () => {
    const linkDir = path.join(tempRoot, "link-into-repo");
    symlinkSync(fakeRepo, linkDir);
    expect(() => assertSafeOutputPath(path.join(linkDir, "o.json"), "--out", { repoRoot: fakeRepo })).toThrow(CliUsageError);
  });

  it("assertSafeOutputPath: 실제 저장소 루트 기본값, 출력 경로가 디렉터리면 거부", () => {
    expect(() => assertSafeOutputPath(resolveRepoPath("apps/api/out.json"), "--out")).toThrow(CliUsageError);
    expect(() => assertSafeOutputPath(tempRoot, "--out")).toThrow(CliUsageError);
  });

  it("assertSafeOutputPath(LOW-1): 저장소 밖 출력이 저장소 안을 가리키는 깨진 링크면 거부, 대상 미생성", () => {
    const options = { repoRoot: fakeRepo };
    const outside = path.join(tempRoot, "out.json");
    symlinkSync(path.join(fakeRepo, "apps", "evil.json"), outside);
    expect(() => assertSafeOutputPath(outside, "--out", options)).toThrow(/심볼릭 링크/);
    expect(readdirSync(fakeRepo)).toEqual([]);
  });

  it("assertSafeOutputPath(LOW-1): data/aihub 안의 깨진 링크가 저장소 밖을 가리켜도 거부", () => {
    const options = { repoRoot: fakeRepo };
    const aihub = path.join(fakeRepo, "data", "aihub");
    mkdirSync(aihub, { recursive: true });
    const link = path.join(aihub, "o.json");
    symlinkSync(path.join(tempRoot, "elsewhere", "target.json"), link);
    expect(() => assertSafeOutputPath(link, "--out", options)).toThrow(CliUsageError);
    expect(readdirSync(tempRoot).sort()).toEqual(["repo"]);
  });

  it("assertSafeOutputPath(LOW-1): 살아 있는 최종 링크도 거부", () => {
    const target = path.join(tempRoot, "real.json");
    writeFileSync(target, "{}");
    const link = path.join(tempRoot, "live-link.json");
    symlinkSync(target, link);
    expect(() => assertSafeOutputPath(link, "--out", { repoRoot: fakeRepo })).toThrow(/심볼릭 링크/);
  });

  it("assertSafeOutputPath(LOW-1): 중간 디렉터리가 깨진 링크면 거부, 살아 있는 중간 링크는 허용", () => {
    const brokenDir = path.join(tempRoot, "broken-dir");
    symlinkSync(path.join(tempRoot, "missing-dir"), brokenDir);
    expect(() => assertSafeOutputPath(path.join(brokenDir, "sub", "o.json"), "--out", { repoRoot: fakeRepo })).toThrow(
      /깨진 심볼릭 링크/,
    );
    const liveTarget = path.join(tempRoot, "live-dir");
    mkdirSync(liveTarget);
    const liveDir = path.join(tempRoot, "live-dir-link");
    symlinkSync(liveTarget, liveDir);
    expect(() => assertSafeOutputPath(path.join(liveDir, "sub", "o.json"), "--out", { repoRoot: fakeRepo })).not.toThrow();
  });

  it("parseOutputEvalSet(LOW-2): 통과하면 데이터, 실패하면 경로·코드만 로그하고 null", () => {
    const lines: string[] = [];
    const valid = {
      schemaVersion: "sp2-evalset-v1",
      evalSetVersion: "v",
      dataset: "AIHUB_71859",
      corpusParserVersion: "sp1-v1",
      generator: null,
      queries: [],
    };
    expect(parseOutputEvalSet(valid, (m) => lines.push(m))).toEqual(valid);
    expect(lines).toEqual([]);
    expect(parseOutputEvalSet({ ...valid, queries: [{ queryId: "q bad" }] }, (m) => lines.push(m))).toBeNull();
    expect(lines[0]).toMatch(/^\[ERROR\] OUTPUT_SCHEMA_INVALID: queries\.0\./);
  });

  it("assertDistinctPaths: 같은 파일이면 거부", () => {
    const a = path.join(tempRoot, "a.json");
    expect(() =>
      assertDistinctPaths([
        { label: "--corpus", path: a },
        { label: "--out", path: path.join(tempRoot, ".", "a.json") },
      ]),
    ).toThrow(CliUsageError);
    expect(() =>
      assertDistinctPaths([
        { label: "--corpus", path: a },
        { label: "--out", path: path.join(tempRoot, "b.json") },
      ]),
    ).not.toThrow();
  });

  it("writeTextFile은 부모 디렉터리를 만든다", () => {
    const file = path.join(tempRoot, "x", "y", "z.txt");
    writeTextFile(file, "ok\n");
    expect(readRegularFile(file, "--x")).toBe("ok\n");
  });
});
