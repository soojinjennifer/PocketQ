import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EVAL_FIXTURE_CORPUS, EVAL_FIXTURE_GOLD, EVAL_FIXTURE_RUN } from "../../../test-support/syntheticNormalizedItem";
import { scoreReportSchema } from "../evaluation/scoreRun";
import { runBaseline } from "./baseline";
import { runEvalDraft } from "./eval-draft";
import { parseScoreArgs, resolveScorePaths, runScore, type ScoreCliOptions } from "./score";

const silent = (): void => undefined;

describe("parseScoreArgs", () => {
  it("필수 인자 4개", () => {
    const argv = ["--corpus", "c", "--eval-set", "e", "--run", "r", "--out", "o"];
    expect(parseScoreArgs(["--", ...argv])).toEqual({ ok: true, options: { corpus: "c", evalSet: "e", run: "r", out: "o" } });
    for (let i = 0; i < argv.length; i += 2) {
      expect(parseScoreArgs([...argv.slice(0, i), ...argv.slice(i + 2)]).ok).toBe(false);
    }
    expect(parseScoreArgs([...argv, "--k", "5"]).ok).toBe(false);
    expect(parseScoreArgs([...argv, "extra"]).ok).toBe(false);
    expect(resolveScorePaths({ corpus: "c", evalSet: "e", run: "/r", out: "o" }, "/w")).toEqual({
      corpus: "/w/c",
      evalSet: "/w/e",
      run: "/r",
      out: "/w/o",
    });
  });
});

describe("runScore", () => {
  let tempRoot: string;
  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), "sp2-score-cli-"));
  });
  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });
  const options = (overrides: Partial<ScoreCliOptions>): ScoreCliOptions => ({
    corpus: EVAL_FIXTURE_CORPUS,
    evalSet: EVAL_FIXTURE_GOLD,
    run: EVAL_FIXTURE_RUN,
    out: path.join(tempRoot, "score.json"),
    ...overrides,
  });

  it("손계산 런 채점: 리포트 스키마 통과, 재실행 바이트 동일, 텍스트/경로/시각 없음", () => {
    const texts: string[] = [];
    for (const name of ["a.json", "b.json"]) {
      const lines: string[] = [];
      expect(runScore(options({ out: path.join(tempRoot, name) }), (m) => lines.push(m)).exitCode).toBe(0);
      expect(lines.some((line) => line.startsWith("overall: queries=5 | R@5=0.500000 (n=3)"))).toBe(true);
      expect(lines.some((line) => line.startsWith("overall: ") && line.endsWith(" | unj@5=0.475000 (n=4) | unj@10=0.458333 (n=4)"))).toBe(true);
      expect(lines.some((line) => line.startsWith("split=test: ") && line.endsWith(" | unj@5=0.000000 (n=1) | unj@10=0.000000 (n=1)"))).toBe(true);
      expect(lines).toContain("[WARN] RESULT_QUERY_NOT_IN_EVAL_SET x1 (무시)");
      texts.push(readFileSync(path.join(tempRoot, name), "utf-8"));
    }
    expect(texts[1]).toBe(texts[0]);
    const report = scoreReportSchema.parse(JSON.parse(texts[0] ?? ""));
    expect(report.overall.recallAt5).toEqual({ mean: 0.5, n: 3 });
    expect(texts[0]).not.toContain("합성");
    expect(texts[0]).not.toContain(tempRoot);
    expect(texts[0]).not.toMatch(/elapsed|\d{4}-\d{2}-\d{2}T/);
  });

  it("DUPLICATE_RANKED_ITEM 런은 3, SELF_IN_RESULTS는 경고만", () => {
    const run = JSON.parse(readFileSync(EVAL_FIXTURE_RUN, "utf-8")) as { results: unknown[] };
    const dup = path.join(tempRoot, "dup.json");
    writeFileSync(dup, JSON.stringify({ ...run, results: [{ queryId: "q1", ranked: [{ itemId: "SYN_EVAL_0002" }, { itemId: "SYN_EVAL_0002" }] }] }));
    const lines: string[] = [];
    expect(runScore(options({ run: dup }), (m) => lines.push(m)).exitCode).toBe(3);
    expect(lines).toContain("[ERROR] DUPLICATE_RANKED_ITEM queryId=q1 itemId=SYN_EVAL_0002");

    const self = path.join(tempRoot, "self.json");
    writeFileSync(self, JSON.stringify({ ...run, results: [{ queryId: "q1", ranked: [{ itemId: "SYN_EVAL_0001" }, { itemId: "SYN_EVAL_0002" }] }] }));
    const selfLines: string[] = [];
    const result = runScore(options({ run: self }), (m) => selfLines.push(m));
    expect(result.exitCode).toBe(0);
    expect(result.report?.counts.selfInResults).toBe(1);
    expect(result.report?.perQuery.find((score) => score.queryId === "q1")?.recallAt5).toBe(0.5);
    expect(selfLines.some((line) => line.startsWith("[WARN] SELF_IN_RESULTS x1"))).toBe(true);
  });

  it("런 JSON 오류 2, 없는 파일 1, 출력 경계 위반 1(파일 없음)", () => {
    const bad = path.join(tempRoot, "bad.json");
    writeFileSync(bad, "[]");
    expect(runScore(options({ run: bad }), silent).exitCode).toBe(2);
    expect(runScore(options({ run: path.join(tempRoot, "none.json") }), silent).exitCode).toBe(1);
    const fakeRepo = path.join(tempRoot, "repo");
    mkdirSync(fakeRepo);
    expect(runScore(options({ out: path.join(fakeRepo, "s.json") }), silent, { repoRoot: fakeRepo }).exitCode).toBe(1);
    expect(readdirSync(fakeRepo)).toEqual([]);
  });

  it("엔드투엔드: 초안(라벨 없음) → 베이스라인 → 채점은 NOT VERIFIED(종료 코드 0)", () => {
    const draft = path.join(tempRoot, "draft.json");
    const run = path.join(tempRoot, "run.json");
    const out = path.join(tempRoot, "score.json");
    expect(
      runEvalDraft(
        { corpus: EVAL_FIXTURE_CORPUS, out: draft, sheet: null, seed: "s1", size: 8, poolSize: 10, excludeFlags: [], evalSetVersion: "v" },
        silent,
      ).exitCode,
    ).toBe(0);
    expect(
      runBaseline(
        { method: "lexical", corpus: EVAL_FIXTURE_CORPUS, evalSet: draft, out: run, depth: 10, restrictArea: false, runId: null },
        silent,
      ).exitCode,
    ).toBe(0);
    const lines: string[] = [];
    const result = runScore({ corpus: EVAL_FIXTURE_CORPUS, evalSet: draft, run, out }, (m) => lines.push(m));
    expect(result.exitCode).toBe(0);
    expect(result.report?.config.status).toBe("NOT_VERIFIED_NO_LABELS");
    expect(result.report?.counts).toMatchObject({ evalQueries: 8, labeledQueries: 0, unlabeledQueriesIgnored: 8 });
    expect(lines.some((line) => line.startsWith("NOT VERIFIED"))).toBe(true);
  });
});
