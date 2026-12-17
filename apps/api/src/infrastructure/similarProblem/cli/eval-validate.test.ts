import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EVAL_FIXTURE_CORPUS, EVAL_FIXTURE_GOLD } from "../../../test-support/syntheticNormalizedItem";
import { parseEvalValidateArgs, resolveEvalValidatePaths, runEvalValidate } from "./eval-validate";

const silent = (): void => undefined;

describe("parseEvalValidateArgs", () => {
  it("필수/선택 인자", () => {
    expect(parseEvalValidateArgs(["--", "--corpus", "c", "--eval-set", "e"])).toEqual({
      ok: true,
      options: { corpus: "c", evalSet: "e", report: null },
    });
    expect(parseEvalValidateArgs(["--corpus", "c", "--eval-set", "e", "--report", "r"]).ok).toBe(true);
    expect(parseEvalValidateArgs(["--corpus", "c"]).ok).toBe(false);
    expect(parseEvalValidateArgs(["--eval-set", "e"]).ok).toBe(false);
    expect(parseEvalValidateArgs(["--corpus", "c", "--eval-set", "e", "x"]).ok).toBe(false);
    expect(parseEvalValidateArgs(["--corpus", "c", "--eval-set", "e", "--fix"]).ok).toBe(false);
  });

  it("상대경로 해석", () => {
    expect(resolveEvalValidatePaths({ corpus: "c", evalSet: "/e", report: "r" }, "/w")).toEqual({
      corpus: "/w/c",
      evalSet: "/e",
      report: "/w/r",
    });
  });
});

describe("runEvalValidate", () => {
  let tempRoot: string;
  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), "sp2-validate-cli-"));
  });
  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it("gold는 종료 코드 0, 리포트는 재실행 바이트 동일이며 텍스트/경로 없음", () => {
    const reports: string[] = [];
    for (const name of ["a.json", "b.json"]) {
      const report = path.join(tempRoot, name);
      const lines: string[] = [];
      const result = runEvalValidate({ corpus: EVAL_FIXTURE_CORPUS, evalSet: EVAL_FIXTURE_GOLD, report }, (m) => lines.push(m));
      expect(result.exitCode).toBe(0);
      expect(lines).toContain("[WARN] LABELS_WITHOUT_LABELER x1");
      reports.push(readFileSync(report, "utf-8"));
    }
    expect(reports[1]).toBe(reports[0]);
    expect(reports[0]).not.toContain("합성 문항");
    expect(reports[0]).not.toContain(tempRoot);
  });

  it("검증 오류는 3, JSON/스키마 오류는 2, 없는 파일은 1", () => {
    const gold = JSON.parse(readFileSync(EVAL_FIXTURE_GOLD, "utf-8")) as { corpusParserVersion: string };
    const mismatch = path.join(tempRoot, "mismatch.json");
    writeFileSync(mismatch, JSON.stringify({ ...gold, corpusParserVersion: "sp1-v0" }));
    const lines: string[] = [];
    expect(runEvalValidate({ corpus: EVAL_FIXTURE_CORPUS, evalSet: mismatch, report: null }, (m) => lines.push(m)).exitCode).toBe(3);
    expect(lines).toContain("[ERROR] PARSER_VERSION_MISMATCH queryId=- itemId=-");

    const badJson = path.join(tempRoot, "bad.json");
    writeFileSync(badJson, "{");
    expect(runEvalValidate({ corpus: EVAL_FIXTURE_CORPUS, evalSet: badJson, report: null }, silent).exitCode).toBe(2);
    const badSchema = path.join(tempRoot, "schema.json");
    writeFileSync(badSchema, JSON.stringify({ ...gold, schemaVersion: "x" }));
    const schemaLines: string[] = [];
    expect(runEvalValidate({ corpus: EVAL_FIXTURE_CORPUS, evalSet: badSchema, report: null }, (m) => schemaLines.push(m)).exitCode).toBe(2);
    expect(schemaLines.at(-1)).toBe("[ERROR] --eval-set: SCHEMA_INVALID: schemaVersion (invalid_value)");

    expect(runEvalValidate({ corpus: EVAL_FIXTURE_CORPUS, evalSet: path.join(tempRoot, "none.json"), report: null }, silent).exitCode).toBe(1);
    expect(runEvalValidate({ corpus: tempRoot, evalSet: EVAL_FIXTURE_GOLD, report: null }, silent).exitCode).toBe(1);
  });

  it("리포트 출력 경계 위반은 1이고 파일을 만들지 않는다", () => {
    const fakeRepo = path.join(tempRoot, "repo");
    mkdirSync(fakeRepo);
    const result = runEvalValidate(
      { corpus: EVAL_FIXTURE_CORPUS, evalSet: EVAL_FIXTURE_GOLD, report: path.join(fakeRepo, "r.json") },
      silent,
      { repoRoot: fakeRepo },
    );
    expect(result.exitCode).toBe(1);
    expect(readdirSync(fakeRepo)).toEqual([]);
  });
});
