import { describe, expect, it } from "vitest";
import { EVAL_FIXTURE_GOLD, corpusFromItems, loadFixtureCorpus, readFixtureJson } from "../../../test-support/syntheticNormalizedItem";
import { acceptedPreviousEvalSetVersions, evalSetSchema, isLabeledQuery, type EvalQuery, type EvalSet } from "./evalSetSchema";
import { validateEvalSet } from "./validateEvalSet";

const corpus = loadFixtureCorpus();
const gold = (): EvalSet => evalSetSchema.parse(readFixtureJson(EVAL_FIXTURE_GOLD));

function base(queries: EvalQuery[]): EvalSet {
  return { ...gold(), queries };
}

function query(overrides: Partial<EvalQuery>): EvalQuery {
  return {
    queryId: "qx",
    itemId: "SYN_EVAL_0001",
    labeler: "synthetic-labeler",
    labeledAt: "2026-12-17",
    labels: [{ itemId: "SYN_EVAL_0002", relevance: 2 }],
    ...overrides,
  };
}

function errorCodes(evalSet: EvalSet, target = corpus): string[] {
  return validateEvalSet(evalSet, target).errors.map((error) => error.code);
}

describe("evalSetSchema", () => {
  it("합성 gold fixture가 스키마를 통과하고, 한글 itemId 기반 queryId도 허용한다", () => {
    expect(gold().queries).toHaveLength(6);
    expect(evalSetSchema.safeParse({ ...gold(), queries: [query({ queryId: "q-S3_고등_1_000001" })] }).success).toBe(true);
  });

  it.each([
    ["queryId 공백", { queryId: "q 1" }],
    ["queryId 슬래시", { queryId: "q/1" }],
    ["labeledAt 형식", { labeledAt: "2026/12/17" }],
    ["알 수 없는 split", { split: "train" }],
    ["알 수 없는 필드", { extra: 1 }],
  ])("잘못된 쿼리는 스키마 오류: %s", (_name, overrides) => {
    expect(evalSetSchema.safeParse({ ...gold(), queries: [{ ...query({}), ...overrides }] }).success).toBe(false);
  });

  it("schemaVersion/dataset 리터럴", () => {
    expect(evalSetSchema.safeParse({ ...gold(), schemaVersion: "v0" }).success).toBe(false);
    expect(evalSetSchema.safeParse({ ...gold(), dataset: "OTHER" }).success).toBe(false);
  });

  it("isLabeledQuery = labeler 있음 && 라벨 ≥ 1", () => {
    expect(isLabeledQuery({ labeler: "a", labels: [{ itemId: "x", relevance: 0 }] })).toBe(true);
    expect(isLabeledQuery({ labeler: null, labels: [{ itemId: "x", relevance: 2 }] })).toBe(false);
    expect(isLabeledQuery({ labeler: "a", labels: [] })).toBe(false);
  });
});

describe("validateEvalSet", () => {
  it("깨끗한 gold는 오류 0, 경고/분포/rel-2 없는 쿼리를 보고한다", () => {
    const report = validateEvalSet(gold(), corpus);
    expect(report.ok).toBe(true);
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual([
      { code: "LABELS_DO_NOT_COVER_POOL", queryId: "q1", itemId: null },
      { code: "LABELS_WITHOUT_LABELER", queryId: "q5", itemId: null },
    ]);
    expect(report.labeledQueriesNotCoveringPool).toEqual(["q1"]);
    expect(report.counts).toEqual({ queries: 6, labeledQueries: 5, unlabeledQueries: 1, labels: 11, labelsOutsideCandidates: 0 });
    expect(report.labeledQueriesWithoutRel2).toEqual(["q2", "q6"]);
    expect(report.distribution).toEqual({
      grade: { "고등학교 1학년": 2, "중학교 1학년": 4 },
      difficulty: { 중: 2, 하: 4 },
      problemType: { 객관식: 2, 주관식: 4 },
      areaKey: { "10공수1-01": 2, "9수01": 3, "9수02": 1 },
    });
    expect(Object.values(report.flaggedQueries).every((entry) => entry.count === 0)).toBe(true);
    expect(JSON.stringify(report)).not.toContain("합성 문항");
  });

  it.each([
    ["UNKNOWN_QUERY_ITEM", [query({ itemId: "SYN_MISSING" })]],
    ["UNKNOWN_LABEL_ITEM", [query({ labels: [{ itemId: "SYN_MISSING", relevance: 1 }] })]],
    ["UNKNOWN_CANDIDATE_ITEM", [query({ candidates: [{ itemId: "SYN_MISSING", reason: "SAME_AREA_KEY" }] })]],
    ["SELF_LABEL", [query({ labels: [{ itemId: "SYN_EVAL_0001", relevance: 2 }] })]],
    ["SELF_CANDIDATE", [query({ candidates: [{ itemId: "SYN_EVAL_0001", reason: "SAME_STANDARD_CODE" }], labels: [] })]],
    ["DUPLICATE_QUERY_ID", [query({}), query({ itemId: "SYN_EVAL_0003" })]],
    [
      "DUPLICATE_LABEL",
      [query({ labels: [{ itemId: "SYN_EVAL_0002", relevance: 2 }, { itemId: "SYN_EVAL_0002", relevance: 1 }] })],
    ],
    [
      "DUPLICATE_CANDIDATE",
      [
        query({
          candidates: [
            { itemId: "SYN_EVAL_0002", reason: "SAME_STANDARD_CODE" },
            { itemId: "SYN_EVAL_0002", reason: "SAME_AREA_KEY" },
          ],
        }),
      ],
    ],
  ])("%s 오류", (code, queries) => {
    const report = validateEvalSet(base(queries), corpus);
    expect(report.ok).toBe(false);
    expect(report.errors.map((error) => error.code)).toEqual([code]);
  });

  it.each([1.5, -1, 3, Number.NaN])("relevance %s는 INVALID_RELEVANCE", (relevance) => {
    expect(errorCodes(base([query({ labels: [{ itemId: "SYN_EVAL_0002", relevance }] })]))).toEqual(["INVALID_RELEVANCE"]);
  });

  it("PARSER_VERSION_MISMATCH와 EMPTY_CORPUS", () => {
    expect(errorCodes({ ...gold(), corpusParserVersion: "sp1-v0" })).toEqual(["PARSER_VERSION_MISMATCH"]);
    expect(errorCodes(gold(), corpusFromItems([]))).toContain("EMPTY_CORPUS");
  });

  it("경고: DUPLICATE_QUERY_ITEM, LABELER_WITHOUT_LABELED_AT, LABEL_OUTSIDE_CANDIDATES(개수)", () => {
    const report = validateEvalSet(
      base([
        query({ queryId: "qa", candidates: [{ itemId: "SYN_EVAL_0003", reason: "SAME_STANDARD_CODE" }] }),
        query({ queryId: "qb", labeledAt: null }),
      ]),
      corpus,
    );
    expect(report.ok).toBe(true);
    expect(report.warnings).toEqual([
      { code: "LABELS_DO_NOT_COVER_POOL", queryId: "qa", itemId: null },
      { code: "LABEL_OUTSIDE_CANDIDATES", queryId: "qa", itemId: "SYN_EVAL_0002" },
      { code: "DUPLICATE_QUERY_ITEM", queryId: "qb", itemId: "SYN_EVAL_0001" },
      { code: "LABELER_WITHOUT_LABELED_AT", queryId: "qb", itemId: null },
    ]);
    expect(report.counts.labelsOutsideCandidates).toBe(1);
  });

  it("SP-1 품질 플래그가 있는 쿼리를 플래그별로 모은다", () => {
    const report = validateEvalSet(
      base([
        query({ queryId: "q-short", itemId: "SYN_EVAL_0013", labels: [] , labeler: null, labeledAt: null }),
        query({ queryId: "q-no22", itemId: "SYN_EVAL_0014", labels: [], labeler: null, labeledAt: null }),
      ]),
      corpus,
    );
    expect(report.flaggedQueries.SHORT_STEM).toEqual({ count: 1, queryIds: ["q-short"] });
    expect(report.flaggedQueries.NO_2022_STANDARD).toEqual({ count: 1, queryIds: ["q-no22"] });
    expect(report.distribution.areaKey).toEqual({ "10공수1-01": 1 });
    expect(report.counts.unlabeledQueries).toBe(2);
  });
});

describe("SP-2.2 스키마·검증 추가", () => {
  const augmentation = (fromEvalSetVersion: string): NonNullable<EvalSet["augmentations"]>[number] => ({
    tool: "similar:eval-augment",
    fromEvalSetVersion,
    depth: 10,
    runs: [{ runId: "syn-run", corpusParserVersion: "sp1-v1", candidatesAdded: 1 }],
    candidatesAdded: 1,
  });

  it("RETRIEVED_TOP_K 사유와 augmentations를 파싱하고, 기존 파일(augmentations 없음)도 그대로 파싱한다", () => {
    const withPooled = {
      ...gold(),
      augmentations: [augmentation("sp2-synthetic-gold-v0")],
      queries: [query({ candidates: [{ itemId: "SYN_EVAL_0002", reason: "RETRIEVED_TOP_K" }] })],
    };
    expect(evalSetSchema.parse(withPooled)).toEqual(withPooled);
    expect(Object.keys(evalSetSchema.parse(withPooled))).toEqual([
      "schemaVersion",
      "evalSetVersion",
      "dataset",
      "corpusParserVersion",
      "generator",
      "augmentations",
      "queries",
    ]);
    expect("augmentations" in gold()).toBe(false);
    expect(evalSetSchema.safeParse({ ...gold(), augmentations: [{ ...augmentation("x"), runs: [] }] }).success).toBe(false);
    expect(evalSetSchema.safeParse({ ...gold(), augmentations: [{ ...augmentation("x"), tool: "other" }] }).success).toBe(false);
    expect(evalSetSchema.safeParse({ ...gold(), queries: [{ ...query({}), candidates: [{ itemId: "SYN_EVAL_0002", reason: "OTHER" }] }] }).success).toBe(false);
  });

  it("acceptedPreviousEvalSetVersions: 오래된 것부터, 중복·현재 버전 제외", () => {
    expect(acceptedPreviousEvalSetVersions(gold())).toEqual([]);
    expect(
      acceptedPreviousEvalSetVersions({ evalSetVersion: "v.p2", augmentations: [augmentation("v"), augmentation("v.p1"), augmentation("v")] }),
    ).toEqual(["v", "v.p1"]);
  });

  it("INVALID_AUGMENTATION_LINEAGE: 현재 버전과 같은 fromEvalSetVersion 또는 계보 내 중복", () => {
    expect(errorCodes({ ...gold(), augmentations: [augmentation("sp2-synthetic-gold-v0")] })).toEqual([]);
    expect(errorCodes({ ...gold(), augmentations: [augmentation("sp2-synthetic-gold-v1")] })).toEqual(["INVALID_AUGMENTATION_LINEAGE"]);
    expect(errorCodes({ ...gold(), augmentations: [augmentation("a"), augmentation("a")] })).toEqual(["INVALID_AUGMENTATION_LINEAGE"]);
  });

  it("LABELS_DO_NOT_COVER_POOL: 라벨된 쿼리 + 후보 정의 + 자기 아닌 미라벨 후보 ≥1일 때만", () => {
    const report = validateEvalSet(
      base([
        query({ queryId: "q-covered", candidates: [{ itemId: "SYN_EVAL_0002", reason: "SAME_STANDARD_CODE" }] }),
        query({
          queryId: "q-open",
          itemId: "SYN_EVAL_0003",
          candidates: [
            { itemId: "SYN_EVAL_0002", reason: "SAME_STANDARD_CODE" },
            { itemId: "SYN_EVAL_0004", reason: "RETRIEVED_TOP_K" },
          ],
        }),
        query({ queryId: "q-nopool", itemId: "SYN_EVAL_0004" }),
        query({
          queryId: "q-unlabeled",
          itemId: "SYN_EVAL_0005",
          labeler: null,
          labeledAt: null,
          labels: [],
          candidates: [{ itemId: "SYN_EVAL_0002", reason: "SAME_STANDARD_CODE" }],
        }),
      ]),
      corpus,
    );
    expect(report.ok).toBe(true);
    expect(report.warnings).toEqual([{ code: "LABELS_DO_NOT_COVER_POOL", queryId: "q-open", itemId: null }]);
    expect(report.labeledQueriesNotCoveringPool).toEqual(["q-open"]);
  });
});
