import { describe, expect, it } from "vitest";
import {
  EVAL_FIXTURE_GOLD,
  EVAL_FIXTURE_RUN,
  loadFixtureCorpus,
  readFixtureJson,
} from "../../../test-support/syntheticNormalizedItem";
import { evalSetSchema } from "./evalSetSchema";
import { runFileSchema, validateRunFile, type RunFile } from "./runFileSchema";

const corpus = loadFixtureCorpus();
const evalSet = evalSetSchema.parse(readFixtureJson(EVAL_FIXTURE_GOLD));
const run = (): RunFile => runFileSchema.parse(readFixtureJson(EVAL_FIXTURE_RUN));

describe("runFileSchema", () => {
  it("손계산 런 fixture가 통과하고 잘못된 형식은 거부한다", () => {
    expect(run().results).toHaveLength(6);
    expect(runFileSchema.safeParse({ ...run(), runFormatVersion: "v0" }).success).toBe(false);
    expect(runFileSchema.safeParse({ ...run(), runId: "bad id" }).success).toBe(false);
    expect(runFileSchema.safeParse({ ...run(), results: [{ queryId: "q1", ranked: [{ itemId: "x", rank: 1 }] }] }).success).toBe(
      false,
    );
  });
});

describe("validateRunFile", () => {
  it("fixture: 오류 없음, 평가셋에 없는 queryId 1건 경고", () => {
    const report = validateRunFile(run(), corpus, evalSet);
    expect(report.ok).toBe(true);
    expect(report.resultsNotInEvalSet).toBe(1);
    expect(report.warnings).toEqual([{ code: "RESULT_QUERY_NOT_IN_EVAL_SET", queryId: "q-not-in-set", itemId: null }]);
  });

  it("DUPLICATE_RANKED_ITEM, DUPLICATE_RESULT_QUERY, UNKNOWN_RESULT_ITEM, PARSER_VERSION_MISMATCH", () => {
    const base = run();
    const broken: RunFile = {
      ...base,
      corpusParserVersion: "sp1-v0",
      results: [
        { queryId: "q1", ranked: [{ itemId: "SYN_EVAL_0002" }, { itemId: "SYN_EVAL_0002" }] },
        { queryId: "q1", ranked: [] },
        { queryId: "q2", ranked: [{ itemId: "SYN_MISSING" }] },
      ],
    };
    expect(validateRunFile(broken, corpus, evalSet).errors.map((error) => error.code)).toEqual([
      "PARSER_VERSION_MISMATCH",
      "DUPLICATE_RANKED_ITEM",
      "DUPLICATE_RESULT_QUERY",
      "UNKNOWN_RESULT_ITEM",
    ]);
  });

  it("자기 자신이 결과에 있으면 SELF_IN_RESULTS 경고(오류 아님)", () => {
    const report = validateRunFile(
      { ...run(), results: [{ queryId: "q1", ranked: [{ itemId: "SYN_EVAL_0001" }, { itemId: "SYN_EVAL_0002" }] }] },
      corpus,
      evalSet,
    );
    expect(report.ok).toBe(true);
    expect(report.selfInResults).toBe(1);
    expect(report.warnings).toEqual([{ code: "SELF_IN_RESULTS", queryId: "q1", itemId: "SYN_EVAL_0001" }]);
  });
});
