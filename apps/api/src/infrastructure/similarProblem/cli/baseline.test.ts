import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EVAL_FIXTURE_CORPUS, EVAL_FIXTURE_GOLD } from "../../../test-support/syntheticNormalizedItem";
import { runFileSchema } from "../evaluation/runFileSchema";
import { parseBaselineArgs, resolveBaselinePaths, runBaseline, type BaselineCliOptions } from "./baseline";

const silent = (): void => undefined;
const REQUIRED = ["--corpus", "c", "--eval-set", "e", "--out", "o"];

describe("parseBaselineArgs", () => {
  it("기본값", () => {
    expect(parseBaselineArgs(["--", "--method", "lexical", ...REQUIRED])).toEqual({
      ok: true,
      options: { method: "lexical", corpus: "c", evalSet: "e", out: "o", depth: 100, restrictArea: false, runId: null },
    });
    expect(parseBaselineArgs(["--method", "lexical", ...REQUIRED, "--restrict-area", "--depth", "5", "--run-id", "x.v2"])).toMatchObject({
      ok: true,
      options: { restrictArea: true, depth: 5, runId: "x.v2" },
    });
  });

  it.each([
    [REQUIRED],
    [["--method", "embedding", ...REQUIRED]],
    [["--method", "lexical", "--corpus", "c", "--eval-set", "e"]],
    [["--method", "lexical", ...REQUIRED, "--depth", "0"]],
    [["--method", "lexical", ...REQUIRED, "--depth", "1001"]],
    [["--method", "lexical", ...REQUIRED, "--run-id", "bad id"]],
    [["--method", "standard-match", ...REQUIRED, "--restrict-area"]],
    [["--method", "lexical", ...REQUIRED, "pos"]],
  ])("잘못된 인자: %j", (argv) => {
    expect(parseBaselineArgs(argv).ok).toBe(false);
  });

  it("상대경로 해석", () => {
    const options: BaselineCliOptions = { method: "lexical", corpus: "c", evalSet: "e", out: "o", depth: 1, restrictArea: false, runId: null };
    expect(resolveBaselinePaths(options, "/w")).toMatchObject({ corpus: "/w/c", evalSet: "/w/e", out: "/w/o" });
  });
});

describe("runBaseline", () => {
  let tempRoot: string;
  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), "sp2-baseline-cli-"));
  });
  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });
  const options = (overrides: Partial<BaselineCliOptions>): BaselineCliOptions => ({
    method: "standard-match",
    corpus: EVAL_FIXTURE_CORPUS,
    evalSet: EVAL_FIXTURE_GOLD,
    out: path.join(tempRoot, "run.json"),
    depth: 100,
    restrictArea: false,
    runId: null,
    ...overrides,
  });

  it.each([
    ["standard-match", false],
    ["lexical", false],
    ["lexical", true],
  ] as const)("%s(restrictArea=%s): 런 파일 생성, 재실행 바이트 동일", (method, restrictArea) => {
    const texts: string[] = [];
    for (const name of ["a.json", "b.json"]) {
      const out = path.join(tempRoot, name);
      const lines: string[] = [];
      expect(runBaseline(options({ method, restrictArea, out }), (m) => lines.push(m)).exitCode).toBe(0);
      expect(lines.some((line) => /^elapsedMs=\d+$/.test(line))).toBe(true);
      texts.push(readFileSync(out, "utf-8"));
    }
    expect(texts[1]).toBe(texts[0]);
    const run = runFileSchema.parse(JSON.parse(texts[0] ?? ""));
    expect(run.results).toHaveLength(6);
    expect(texts[0]).not.toContain("합성");
    expect(readdirSync(tempRoot).sort()).toEqual(["a.json", "b.json"]);
  });

  it("평가셋 검증 실패는 3, 출력 경계 위반은 1(파일 없음)", () => {
    const gold = JSON.parse(readFileSync(EVAL_FIXTURE_GOLD, "utf-8")) as { queries: unknown[] };
    const broken = path.join(tempRoot, "broken.json");
    writeFileSync(broken, JSON.stringify({ ...gold, queries: [...gold.queries, { queryId: "qz", itemId: "SYN_MISSING", labeler: null, labeledAt: null, labels: [] }] }));
    expect(runBaseline(options({ evalSet: broken }), silent).exitCode).toBe(3);
    const fakeRepo = path.join(tempRoot, "repo");
    mkdirSync(fakeRepo);
    expect(runBaseline(options({ out: path.join(fakeRepo, "run.json") }), silent, { repoRoot: fakeRepo }).exitCode).toBe(1);
    expect(readdirSync(fakeRepo)).toEqual([]);
    expect(readdirSync(tempRoot).sort()).toEqual(["broken.json", "repo"]);
  });
});
