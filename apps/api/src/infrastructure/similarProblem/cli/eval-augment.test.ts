import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EVAL_FIXTURE_CORPUS, EVAL_FIXTURE_DIR, loadFixtureCorpus, readFixtureJson } from "../../../test-support/syntheticNormalizedItem";
import { evalSetSchema } from "../evaluation/evalSetSchema";
import { runFileSchema, type RunFile } from "../evaluation/runFileSchema";
import { validateEvalSet } from "../evaluation/validateEvalSet";
import { parseEvalAugmentArgs, resolveEvalAugmentPaths, runEvalAugment, type EvalAugmentCliOptions } from "./eval-augment";

const silent = (): void => undefined;
const corpus = loadFixtureCorpus();
const AUGMENT_DIR = path.join(EVAL_FIXTURE_DIR, "augment");
const POOL = path.join(AUGMENT_DIR, "evalset.pool.json");
const RUN_A = path.join(AUGMENT_DIR, "run.aug-a.json");
const RUN_B = path.join(AUGMENT_DIR, "run.aug-b.json");

describe("parseEvalAugmentArgs", () => {
  const argv = ["--eval-set", "e", "--corpus", "c", "--runs", "a.json, b.json", "--out", "o"];

  it("필수 4개, 기본 depth 10, runs 쉼표 분리(trim)", () => {
    expect(parseEvalAugmentArgs(["--", ...argv])).toEqual({
      ok: true,
      options: { evalSet: "e", corpus: "c", runs: ["a.json", "b.json"], out: "o", depth: 10, evalSetVersion: null, report: null },
    });
    expect(parseEvalAugmentArgs([...argv, "--depth", "5", "--eval-set-version", "v.p1", "--report", "r"])).toMatchObject({
      ok: true,
      options: { depth: 5, evalSetVersion: "v.p1", report: "r" },
    });
    for (let i = 0; i < argv.length; i += 2) expect(parseEvalAugmentArgs([...argv.slice(0, i), ...argv.slice(i + 2)]).ok).toBe(false);
  });

  it.each([
    ["depth 0", ["--depth", "0"]],
    ["depth 101", ["--depth", "101"]],
    ["depth 소수", ["--depth", "1.5"]],
    ["버전 공백", ["--eval-set-version", "bad version"]],
    ["버전 빈 값", ["--eval-set-version", ""]],
    ["버전 81자", ["--eval-set-version", "v".repeat(81)]],
    ["빈 report", ["--report", " "]],
    ["알 수 없는 옵션", ["--overwrite"]],
    ["위치 인자", ["extra"]],
  ])("인자 오류: %s", (_name, extra) => {
    expect(parseEvalAugmentArgs([...argv, ...extra]).ok).toBe(false);
  });

  it("빈 runs 조각·21개 이상은 거부, 1·20개 경계 허용, 경로 해석", () => {
    const withRuns = (runs: string): ReturnType<typeof parseEvalAugmentArgs> =>
      parseEvalAugmentArgs(["--eval-set", "e", "--corpus", "c", "--runs", runs, "--out", "o"]);
    for (const runs of ["a,,b", "a,", ",a", " , ", ""]) expect(withRuns(runs).ok).toBe(false);
    expect(withRuns("a").ok).toBe(true);
    expect(withRuns(Array.from({ length: 20 }, (_, i) => `r${i}`).join(",")).ok).toBe(true);
    expect(withRuns(Array.from({ length: 21 }, (_, i) => `r${i}`).join(",")).ok).toBe(false);
    expect(parseEvalAugmentArgs([...argv, "--depth", "1"]).ok).toBe(true);
    expect(parseEvalAugmentArgs([...argv, "--depth", "100"]).ok).toBe(true);
    expect(
      resolveEvalAugmentPaths(
        { evalSet: "e", corpus: "/c", runs: ["a", "/b"], out: "o", depth: 10, evalSetVersion: null, report: "r" },
        "/w",
      ),
    ).toEqual({ evalSet: "/w/e", corpus: "/c", runs: ["/w/a", "/b"], out: "/w/o", depth: 10, evalSetVersion: null, report: "/w/r" });
  });
});

describe("runEvalAugment", () => {
  let tempRoot: string;
  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), "sp22-augment-cli-"));
  });
  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });
  const options = (overrides: Partial<EvalAugmentCliOptions>): EvalAugmentCliOptions => ({
    evalSet: POOL,
    corpus: EVAL_FIXTURE_CORPUS,
    runs: [RUN_A, RUN_B],
    out: path.join(tempRoot, "out", "pooled.json"),
    depth: 3,
    evalSetVersion: null,
    report: null,
    ...overrides,
  });
  const writeRun = (name: string, mutate: (run: RunFile) => RunFile): string => {
    const file = path.join(tempRoot, name);
    writeFileSync(file, JSON.stringify(mutate(runFileSchema.parse(readFixtureJson(RUN_A)))));
    return file;
  };

  it("보강 출력·보고서, 재실행·런 순서 바꿔도 바이트 동일, 로그에 텍스트 없음, 출력 검증 통과", () => {
    const outputs: string[] = [];
    const reports: string[] = [];
    for (const [name, runs] of [
      ["a", [RUN_A, RUN_B]],
      ["b", [RUN_B, RUN_A]],
    ] as const) {
      const lines: string[] = [];
      const out = path.join(tempRoot, `${name}.json`);
      const report = path.join(tempRoot, `${name}.report.json`);
      const result = runEvalAugment(options({ out, report, runs: [...runs] }), (m) => lines.push(m));
      expect(result.exitCode).toBe(0);
      expect(lines[0]).toMatch(/^source usage_mode=REFERENCE_ONLY/);
      expect(lines).toContain("evalSetVersion sp2-synthetic-pool -> sp2-synthetic-pool.p1 depth=3 changed=true");
      expect(lines).toContain("totalAdded=4 queriesAugmented=2 queriesWithoutPool=1 selfSkipped=1");
      expect(lines).toContain("poolSize before min=1 median=1.5 max=2 | after min=2 median=3.5 max=5");
      expect(lines).toContain("lineage=sp2-synthetic-pool -> sp2-synthetic-pool.p1");
      expect(lines).toContain("labeledQueriesNotCoveringPool=1");
      expect(lines.some((line) => /^elapsedMs=\d+$/.test(line))).toBe(true);
      expect(lines.join("\n")).not.toMatch(/합성 문항|합성 정답|NO_CANDIDATES_ADDED/);
      outputs.push(readFileSync(out, "utf-8"));
      reports.push(readFileSync(report, "utf-8"));
    }
    expect(outputs[1]).toBe(outputs[0]);
    expect(reports[1]).toBe(reports[0]);
    const pooled = evalSetSchema.parse(JSON.parse(outputs[0] ?? ""));
    expect(validateEvalSet(pooled, corpus).errors).toEqual([]);
    expect(JSON.parse(reports[0] ?? "")).toMatchObject({ totalAdded: 4, evalSetVersionOut: "sp2-synthetic-pool.p1" });
    expect(reports[0]).not.toContain("합성");
  });

  it("보강 출력을 다시 넣으면 추가 0: 입력 그대로(바이트 동일), [WARN] NO_CANDIDATES_ADDED", () => {
    const first = path.join(tempRoot, "p1.json");
    expect(runEvalAugment(options({ out: first }), silent).exitCode).toBe(0);
    const second = path.join(tempRoot, "p1-again.json");
    const lines: string[] = [];
    expect(runEvalAugment(options({ evalSet: first, out: second }), (m) => lines.push(m)).exitCode).toBe(0);
    expect(readFileSync(second, "utf-8")).toBe(readFileSync(first, "utf-8"));
    expect(lines.some((line) => line.startsWith("[WARN] NO_CANDIDATES_ADDED"))).toBe(true);
    expect(lines).toContain("evalSetVersion sp2-synthetic-pool.p1 -> sp2-synthetic-pool.p1 depth=3 changed=false");
    // 더 깊게 다시 보강하면 .p2, 계보 두 건
    const third = path.join(tempRoot, "p2.json");
    expect(runEvalAugment(options({ evalSet: first, out: third, depth: 10 }), silent).exitCode).toBe(0);
    const p2 = evalSetSchema.parse(JSON.parse(readFileSync(third, "utf-8")));
    expect(p2.evalSetVersion).toBe("sp2-synthetic-pool.p2");
    expect(p2.augmentations?.map((entry) => entry.fromEvalSetVersion)).toEqual(["sp2-synthetic-pool", "sp2-synthetic-pool.p1"]);
  });

  it("--eval-set-version: 입력과 같음·계보에 있음은 1, 다른 이름은 그대로 사용", () => {
    expect(runEvalAugment(options({ evalSetVersion: "sp2-synthetic-pool" }), silent).exitCode).toBe(1);
    const first = path.join(tempRoot, "p1.json");
    expect(runEvalAugment(options({ out: first }), silent).exitCode).toBe(0);
    const lines: string[] = [];
    expect(runEvalAugment(options({ evalSet: first, evalSetVersion: "sp2-synthetic-pool", depth: 10 }), (m) => lines.push(m)).exitCode).toBe(1);
    expect(lines.some((line) => line.startsWith("[ERROR] EVAL_SET_VERSION_COLLISION"))).toBe(true);
    expect(existsSync(path.join(tempRoot, "out"))).toBe(false);
    const named = path.join(tempRoot, "named.json");
    expect(runEvalAugment(options({ out: named, evalSetVersion: "custom-d3" }), silent).exitCode).toBe(0);
    expect(evalSetSchema.parse(JSON.parse(readFileSync(named, "utf-8"))).evalSetVersion).toBe("custom-d3");
  });

  it("런 검증 오류(parserVersion 불일치·알 수 없는 itemId·runId 중복)는 3, 파일 없음", () => {
    const mismatch = writeRun("mismatch.json", (run) => ({ ...run, corpusParserVersion: "sp1-v0" }));
    const unknown = writeRun("unknown.json", (run) => ({ ...run, results: [{ queryId: "qa", ranked: [{ itemId: "SYN_EVAL_NOPE" }] }] }));
    const duplicate = writeRun("dup.json", (run) => ({ ...run, runId: "syn-aug-b" }));
    for (const [runs, code] of [
      [[mismatch], "PARSER_VERSION_MISMATCH"],
      [[unknown], "UNKNOWN_RESULT_ITEM"],
      [[RUN_B, duplicate], "DUPLICATE_RUN_ID"],
    ] as const) {
      const lines: string[] = [];
      expect(runEvalAugment(options({ runs: [...runs] }), (m) => lines.push(m)).exitCode).toBe(3);
      expect(lines.some((line) => line.includes(code))).toBe(true);
    }
    expect(existsSync(path.join(tempRoot, "out"))).toBe(false);
  });

  it("평가셋 parserVersion이 코퍼스와 다르면 평가셋 검증(PARSER_VERSION_MISMATCH)이 먼저 3으로 막는다(RUN_PARSER_VERSION_MISMATCH는 방어용 이중 검사)", () => {
    const evalSet = evalSetSchema.parse(readFixtureJson(POOL));
    const otherEvalSet = path.join(tempRoot, "other-parser.json");
    writeFileSync(otherEvalSet, JSON.stringify({ ...evalSet, corpusParserVersion: "sp1-v9" }));
    const lines: string[] = [];
    expect(runEvalAugment(options({ evalSet: otherEvalSet }), (m) => lines.push(m)).exitCode).toBe(3);
    expect(lines.some((line) => line.includes("PARSER_VERSION_MISMATCH"))).toBe(true);
  });

  it("런 JSON 파손·스키마 오류는 2, 평가셋 검증 오류는 3, 없는 런 파일은 1", () => {
    const broken = path.join(tempRoot, "broken.json");
    writeFileSync(broken, "{bad");
    expect(runEvalAugment(options({ runs: [broken] }), silent).exitCode).toBe(2);
    writeFileSync(broken, JSON.stringify({ runFormatVersion: "sp2-run-v0" }));
    expect(runEvalAugment(options({ runs: [broken] }), silent).exitCode).toBe(2);
    expect(runEvalAugment(options({ runs: [path.join(tempRoot, "missing.json")] }), silent).exitCode).toBe(1);
    const badSet = path.join(tempRoot, "bad-set.json");
    const evalSet = evalSetSchema.parse(readFixtureJson(POOL));
    writeFileSync(badSet, JSON.stringify({ ...evalSet, queries: [...evalSet.queries, { ...evalSet.queries[1], queryId: "qa" }] }));
    expect(runEvalAugment(options({ evalSet: badSet }), silent).exitCode).toBe(3);
    expect(existsSync(path.join(tempRoot, "out"))).toBe(false);
  });

  it("출력 경계: 저장소 안 data/aihub 밖·심볼릭 링크·입력과 같은 경로·report와 out 같음은 1, 파일 없음", () => {
    const fakeRepo = path.join(tempRoot, "repo");
    mkdirSync(fakeRepo);
    expect(runEvalAugment(options({ out: path.join(fakeRepo, "pooled.json") }), silent, { repoRoot: fakeRepo }).exitCode).toBe(1);
    expect(
      runEvalAugment(options({ report: path.join(fakeRepo, "report.json"), out: path.join(fakeRepo, "data", "aihub", "p.json") }), silent, {
        repoRoot: fakeRepo,
      }).exitCode,
    ).toBe(1);
    expect(readdirSync(fakeRepo)).toEqual([]);
    const link = path.join(tempRoot, "link.json");
    symlinkSync(path.join(tempRoot, "target.json"), link);
    expect(runEvalAugment(options({ out: link }), silent).exitCode).toBe(1);
    expect(runEvalAugment(options({ out: POOL }), silent).exitCode).toBe(1);
    expect(runEvalAugment(options({ out: RUN_A }), silent).exitCode).toBe(1);
    const same = path.join(tempRoot, "same.json");
    expect(runEvalAugment(options({ out: same, report: same }), silent).exitCode).toBe(1);
    expect(runEvalAugment(options({ runs: [RUN_A, RUN_A] }), silent).exitCode).toBe(1);
    expect(existsSync(path.join(tempRoot, "target.json"))).toBe(false);
    expect(existsSync(same)).toBe(false);
    const inside = runEvalAugment(options({ out: path.join(fakeRepo, "data", "aihub", "x", "p.json") }), silent, { repoRoot: fakeRepo });
    expect(inside.exitCode).toBe(0);
  });
});
