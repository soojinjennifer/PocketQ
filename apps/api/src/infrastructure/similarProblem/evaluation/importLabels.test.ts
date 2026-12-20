import { describe, expect, it } from "vitest";
import { evalSetSchema, type EvalSet } from "./evalSetSchema";
import { importLabels } from "./importLabels";
import { LABELS_SCHEMA_VERSION, type LabelsFile } from "./labelsFileSchema";

function makeEvalSet(): EvalSet {
  return evalSetSchema.parse({
    schemaVersion: "sp2-evalset-v1",
    evalSetVersion: "sp2-test-v1",
    dataset: "AIHUB_71859",
    corpusParserVersion: "sp1-v1",
    generator: null,
    queries: [
      {
        queryId: "qB",
        itemId: "B0",
        split: "dev",
        notes: "합성 메모",
        labeler: null,
        labeledAt: null,
        candidates: [
          { itemId: "B2", reason: "SAME_STANDARD_CODE" },
          { itemId: "B1", reason: "SAME_AREA_KEY" },
        ],
        labels: [],
      },
      {
        queryId: "qA",
        itemId: "A0",
        labeler: null,
        labeledAt: null,
        candidates: [
          { itemId: "A1", reason: "SAME_STANDARD_CODE" },
          { itemId: "A2", reason: "CROSS_AREA_DISTRACTOR" },
        ],
        labels: [],
      },
      { queryId: "qEmpty", itemId: "E0", labeler: null, labeledAt: null, candidates: [], labels: [] },
      { queryId: "qNoPool", itemId: "N0", labeler: null, labeledAt: null, labels: [] },
      {
        queryId: "qOld",
        itemId: "O0",
        labeler: "prev",
        labeledAt: "2026-12-01",
        candidates: [{ itemId: "O1", reason: "SAME_STANDARD_CODE" }],
        labels: [{ itemId: "O1", relevance: 1 }],
      },
    ],
  });
}

function labelsFile(entries: LabelsFile["entries"], overrides: Partial<LabelsFile> = {}): LabelsFile {
  return {
    schemaVersion: LABELS_SCHEMA_VERSION,
    evalSetVersion: "sp2-test-v1",
    labeler: "owner",
    exportedAt: "2026-12-17T23:30:00.000Z",
    entries,
    ...overrides,
  };
}

const NO_OVERWRITE = { overwrite: false };

describe("importLabels 오류", () => {
  it("evalSetVersion 불일치는 단독 오류로 즉시 종료", () => {
    const result = importLabels(makeEvalSet(), labelsFile([{ queryId: "nope", itemId: "x", relevance: 9 }], { evalSetVersion: "other" }), NO_OVERWRITE);
    expect(result.ok).toBe(false);
    expect(result.evalSet).toBeNull();
    expect(result.errors).toEqual([{ code: "EVAL_SET_VERSION_MISMATCH", queryId: null, itemId: null }]);
  });

  it("UNKNOWN_QUERY_ID / ITEM_NOT_IN_POOL(풀 밖·자기 자신·풀 없음·빈 풀) / DUPLICATE_ENTRY / INVALID_RELEVANCE, 정렬", () => {
    const result = importLabels(
      makeEvalSet(),
      labelsFile([
        { queryId: "qZ", itemId: "Z1", relevance: 1 },
        { queryId: "qA", itemId: "A1", relevance: 2 },
        { queryId: "qA", itemId: "A1", relevance: 2 },
        { queryId: "qA", itemId: "A9", relevance: 1 },
        { queryId: "qA", itemId: "A0", relevance: 1 },
        { queryId: "qA", itemId: "A2", relevance: 1.5 },
        { queryId: "qB", itemId: "B1", relevance: 3 },
        { queryId: "qB", itemId: "B2", relevance: -1 },
        { queryId: "qEmpty", itemId: "X", relevance: 0 },
        { queryId: "qNoPool", itemId: "X", relevance: 0 },
      ]),
      NO_OVERWRITE,
    );
    expect(result.ok).toBe(false);
    expect(result.evalSet).toBeNull();
    expect(result.errors).toEqual([
      { code: "DUPLICATE_ENTRY", queryId: "qA", itemId: "A1" },
      { code: "INVALID_RELEVANCE", queryId: "qA", itemId: "A2" },
      { code: "ITEM_NOT_IN_POOL", queryId: "qA", itemId: "A0" },
      { code: "ITEM_NOT_IN_POOL", queryId: "qA", itemId: "A9" },
      { code: "INVALID_RELEVANCE", queryId: "qB", itemId: "B1" },
      { code: "INVALID_RELEVANCE", queryId: "qB", itemId: "B2" },
      { code: "ITEM_NOT_IN_POOL", queryId: "qEmpty", itemId: "X" },
      { code: "ITEM_NOT_IN_POOL", queryId: "qNoPool", itemId: "X" },
      { code: "UNKNOWN_QUERY_ID", queryId: "qZ", itemId: "Z1" },
    ]);
  });

  it("쿼리 자신이 후보 풀에 들어 있어도 자기 자신 라벨은 ITEM_NOT_IN_POOL", () => {
    const evalSet = makeEvalSet();
    const selfPool: EvalSet = {
      ...evalSet,
      queries: evalSet.queries.map((query) =>
        query.queryId === "qA" ? { ...query, candidates: [...(query.candidates ?? []), { itemId: "A0", reason: "SAME_STANDARD_CODE" as const }] } : query,
      ),
    };
    const result = importLabels(selfPool, labelsFile([{ queryId: "qA", itemId: "A0", relevance: 2 }]), NO_OVERWRITE);
    expect(result.errors).toEqual([{ code: "ITEM_NOT_IN_POOL", queryId: "qA", itemId: "A0" }]);
  });
});

describe("importLabels 분류", () => {
  it("complete는 반영(itemId 정렬, labeler trim, labeledAt=UTC 날짜), partial 건너뜀, untouched 유지, 필드·순서 보존", () => {
    const evalSet = makeEvalSet();
    const result = importLabels(
      evalSet,
      labelsFile(
        [
          { queryId: "qB", itemId: "B2", relevance: 0 },
          { queryId: "qB", itemId: "B1", relevance: 2 },
          { queryId: "qA", itemId: "A2", relevance: 1 },
        ],
        { labeler: "  owner  " },
      ),
      NO_OVERWRITE,
    );
    expect(result.ok).toBe(true);
    const out = result.evalSet;
    if (out === null) throw new Error("evalSet null");
    expect(out.queries.map((query) => query.queryId)).toEqual(["qB", "qA", "qEmpty", "qNoPool", "qOld"]);
    expect(out.queries[0]).toEqual({
      queryId: "qB",
      itemId: "B0",
      split: "dev",
      notes: "합성 메모",
      labeler: "owner",
      labeledAt: "2026-12-17",
      candidates: evalSet.queries[0]?.candidates,
      labels: [
        { itemId: "B1", relevance: 2 },
        { itemId: "B2", relevance: 0 },
      ],
    });
    expect(Object.keys(out.queries[0] ?? {})).toEqual(Object.keys(evalSet.queries[0] ?? {}));
    expect(out.queries[1]).toEqual(evalSet.queries[1]);
    expect(out.queries.slice(2)).toEqual(evalSet.queries.slice(2));
    expect({ ...out, queries: [] }).toEqual({ ...evalSet, queries: [] });
    expect(result.report).toEqual({
      imported: 1,
      overwritten: 0,
      unchanged: 0,
      partial: 1,
      untouched: 3,
      conflict: 0,
      partialQueryIds: ["qA"],
      conflictQueryIds: [],
      relevanceDistribution: { "0": 1, "1": 0, "2": 1 },
      labelsEvalSetVersion: "sp2-test-v1",
      acceptedViaLineage: false,
      extended: 0,
      extendedQueryIds: [],
    });
    // 입력은 변경하지 않는다.
    expect(evalSet).toEqual(makeEvalSet());
  });

  it("기존 라벨과 다르면 conflict(유지), --overwrite면 통째 교체(병합 아님), 같으면 unchanged(멱등)", () => {
    const evalSet = makeEvalSet();
    const different = labelsFile([{ queryId: "qOld", itemId: "O1", relevance: 2 }]);
    const conflict = importLabels(evalSet, different, NO_OVERWRITE);
    expect(conflict.report).toMatchObject({ imported: 0, conflict: 1, conflictQueryIds: ["qOld"], untouched: 4 });
    expect(conflict.evalSet?.queries[4]).toEqual(evalSet.queries[4]);

    const overwritten = importLabels(evalSet, different, { overwrite: true });
    expect(overwritten.report).toMatchObject({ imported: 1, overwritten: 1, conflict: 0, relevanceDistribution: { "0": 0, "1": 0, "2": 1 } });
    const replaced = overwritten.evalSet?.queries[4];
    expect(replaced).toEqual({ ...evalSet.queries[4], labeler: "owner", labeledAt: "2026-12-17", labels: [{ itemId: "O1", relevance: 2 }] });

    if (overwritten.evalSet === null) throw new Error("evalSet null");
    const again = importLabels(overwritten.evalSet, different, NO_OVERWRITE);
    expect(again.report).toMatchObject({ imported: 0, unchanged: 1, conflict: 0 });
    expect(again.evalSet).toEqual(overwritten.evalSet);
    expect(importLabels(overwritten.evalSet, different, { overwrite: true }).report).toMatchObject({ unchanged: 1, overwritten: 0 });
  });

  it("교체는 병합이 아니다: 기존 라벨 중 새 파일에 없는 itemId는 사라진다", () => {
    const evalSet = makeEvalSet();
    const withExtra: EvalSet = {
      ...evalSet,
      queries: evalSet.queries.map((query) =>
        query.queryId === "qOld" ? { ...query, labels: [...query.labels, { itemId: "LEGACY", relevance: 2 }] } : query,
      ),
    };
    const result = importLabels(withExtra, labelsFile([{ queryId: "qOld", itemId: "O1", relevance: 1 }]), { overwrite: true });
    expect(result.evalSet?.queries[4]?.labels).toEqual([{ itemId: "O1", relevance: 1 }]);
  });

  it("labeler만 있고 라벨이 없는 쿼리도 기존 값으로 보고 conflict", () => {
    const evalSet = makeEvalSet();
    const labelerOnly: EvalSet = {
      ...evalSet,
      queries: evalSet.queries.map((query) => (query.queryId === "qA" ? { ...query, labeler: "someone" } : query)),
    };
    const result = importLabels(
      labelerOnly,
      labelsFile([
        { queryId: "qA", itemId: "A1", relevance: 2 },
        { queryId: "qA", itemId: "A2", relevance: 0 },
      ]),
      NO_OVERWRITE,
    );
    expect(result.report).toMatchObject({ conflict: 1, conflictQueryIds: ["qA"] });
  });

  it("빈 entries는 전부 untouched", () => {
    const result = importLabels(makeEvalSet(), labelsFile([]), NO_OVERWRITE);
    expect(result.ok).toBe(true);
    expect(result.report).toMatchObject({ imported: 0, partial: 0, untouched: 5, conflict: 0 });
  });
});

describe("SP-2.2 풀링 보강 후 가져오기", () => {
  /** 보강된 평가셋: qP는 옛 풀(P1,P2) 라벨 완료 후 P3·P4가 추가됨, qN은 미라벨, 계보 sp2-test-v1 → sp2-test-v1.p1. */
  function augmented(): EvalSet {
    return evalSetSchema.parse({
      schemaVersion: "sp2-evalset-v1",
      evalSetVersion: "sp2-test-v1.p1",
      dataset: "AIHUB_71859",
      corpusParserVersion: "sp1-v1",
      generator: null,
      augmentations: [
        {
          tool: "similar:eval-augment",
          fromEvalSetVersion: "sp2-test-v1",
          depth: 10,
          runs: [{ runId: "syn-run", corpusParserVersion: "sp1-v1", candidatesAdded: 3 }],
          candidatesAdded: 3,
        },
      ],
      queries: [
        {
          queryId: "qP",
          itemId: "P0",
          split: "dev",
          labeler: "owner",
          labeledAt: "2026-12-10",
          candidates: [
            { itemId: "P1", reason: "SAME_STANDARD_CODE" },
            { itemId: "P2", reason: "SAME_AREA_KEY" },
            { itemId: "P3", reason: "RETRIEVED_TOP_K" },
            { itemId: "P4", reason: "RETRIEVED_TOP_K" },
          ],
          labels: [
            { itemId: "P1", relevance: 2 },
            { itemId: "P2", relevance: 0 },
            { itemId: "LEGACY", relevance: 1 },
          ],
        },
        {
          queryId: "qN",
          itemId: "N0",
          labeler: null,
          labeledAt: null,
          candidates: [{ itemId: "N1", reason: "RETRIEVED_TOP_K" }],
          labels: [],
        },
      ],
    });
  }
  const file = (entries: LabelsFile["entries"], overrides: Partial<LabelsFile> = {}): LabelsFile =>
    labelsFile(entries, { evalSetVersion: "sp2-test-v1.p1", ...overrides });
  const OLD_POOL: LabelsFile["entries"] = [
    { queryId: "qP", itemId: "P1", relevance: 2 },
    { queryId: "qP", itemId: "P2", relevance: 0 },
  ];
  const NEW_ONLY: LabelsFile["entries"] = [
    { queryId: "qP", itemId: "P3", relevance: 1 },
    { queryId: "qP", itemId: "P4", relevance: 0 },
  ];

  it("계보의 이전 버전 파일은 받아들이고(acceptedViaLineage), 계보 밖 버전은 EVAL_SET_VERSION_MISMATCH", () => {
    const old = importLabels(augmented(), file(OLD_POOL, { evalSetVersion: "sp2-test-v1" }), NO_OVERWRITE);
    expect(old.ok).toBe(true);
    expect(old.report).toMatchObject({ labelsEvalSetVersion: "sp2-test-v1", acceptedViaLineage: true });
    const outside = importLabels(augmented(), file(OLD_POOL, { evalSetVersion: "sp2-test-v0" }), NO_OVERWRITE);
    expect(outside.errors).toEqual([{ code: "EVAL_SET_VERSION_MISMATCH", queryId: null, itemId: null }]);
    expect(outside.report).toMatchObject({ labelsEvalSetVersion: "sp2-test-v0", acceptedViaLineage: false });
    // 보강되지 않은 평가셋은 이전 버전이 없다.
    expect(importLabels(makeEvalSet(), labelsFile([], { evalSetVersion: "sp2-test-v0" }), NO_OVERWRITE).ok).toBe(false);
  });

  it("규칙 1: 옛 파일(옛 풀만)은 partial — 평가셋의 기존 라벨을 잃지 않는다(출력 = 입력)", () => {
    const input = augmented();
    const result = importLabels(input, file(OLD_POOL, { evalSetVersion: "sp2-test-v1" }), NO_OVERWRITE);
    expect(result.report).toMatchObject({ imported: 0, partial: 1, partialQueryIds: ["qP"], untouched: 1, extended: 0, conflict: 0 });
    expect(result.evalSet).toEqual(input);
  });

  it("규칙 7: 새 후보 항목만 있는 파일 → 기존 라벨 + 새 라벨 = 완료(extended), labeler 유지, labeledAt 갱신, 풀 밖 라벨 유지", () => {
    const result = importLabels(augmented(), file(NEW_ONLY), NO_OVERWRITE);
    expect(result.report).toMatchObject({
      imported: 1,
      extended: 1,
      extendedQueryIds: ["qP"],
      overwritten: 0,
      conflict: 0,
      partial: 0,
      relevanceDistribution: { "0": 2, "1": 2, "2": 1 },
    });
    expect(result.evalSet?.queries[0]).toEqual({
      ...augmented().queries[0],
      labeledAt: "2026-12-17",
      labels: [
        { itemId: "LEGACY", relevance: 1 },
        { itemId: "P1", relevance: 2 },
        { itemId: "P2", relevance: 0 },
        { itemId: "P3", relevance: 1 },
        { itemId: "P4", relevance: 0 },
      ],
    });
  });

  it("규칙 7: 새 페이지 전체 내보내기(옛 라벨 같음 + 새 후보)도 extended, 다시 가져오면 unchanged(규칙 5)", () => {
    const full = file([...OLD_POOL, ...NEW_ONLY]);
    const first = importLabels(augmented(), full, NO_OVERWRITE);
    expect(first.report).toMatchObject({ imported: 1, extended: 1 });
    if (first.evalSet === null) throw new Error("evalSet null");
    const again = importLabels(first.evalSet, file([...OLD_POOL, ...NEW_ONLY], { exportedAt: "2026-12-19T01:00:00.000Z" }), NO_OVERWRITE);
    expect(again.report).toMatchObject({ imported: 0, unchanged: 1, conflict: 0, extended: 0 });
    expect(again.evalSet).toEqual(first.evalSet);
  });

  it("규칙 5(의도된 변경): 같은 라벨을 다른 날짜로 다시 가져오면 conflict가 아니라 unchanged", () => {
    const evalSet = makeEvalSet();
    const sameLabelsLaterDate = labelsFile([{ queryId: "qOld", itemId: "O1", relevance: 1 }], { labeler: "prev", exportedAt: "2026-12-20T00:00:00.000Z" });
    const result = importLabels(evalSet, sameLabelsLaterDate, NO_OVERWRITE);
    expect(result.report).toMatchObject({ unchanged: 1, conflict: 0, imported: 0 });
    expect(result.evalSet).toEqual(evalSet);
  });

  it("규칙 4: 기존 라벨과 값이 다르면 conflict, --overwrite면 병합(파일 우선, 풀 밖 기존 라벨 유지)", () => {
    const differing = file([{ queryId: "qP", itemId: "P1", relevance: 1 }, ...NEW_ONLY]);
    const conflict = importLabels(augmented(), differing, NO_OVERWRITE);
    expect(conflict.report).toMatchObject({ conflict: 1, conflictQueryIds: ["qP"], imported: 0 });
    expect(conflict.evalSet).toEqual(augmented());
    const merged = importLabels(augmented(), file([{ queryId: "qP", itemId: "P1", relevance: 1 }, ...NEW_ONLY], { labeler: "other" }), {
      overwrite: true,
    });
    expect(merged.report).toMatchObject({ imported: 1, overwritten: 1, extended: 0 });
    expect(merged.evalSet?.queries[0]).toMatchObject({
      labeler: "other",
      labeledAt: "2026-12-17",
      labels: [
        { itemId: "LEGACY", relevance: 1 },
        { itemId: "P1", relevance: 1 },
        { itemId: "P2", relevance: 0 },
        { itemId: "P3", relevance: 1 },
        { itemId: "P4", relevance: 0 },
      ],
    });
  });

  it("규칙 6: 새 항목만 더하는데 labeler가 다르면 conflict, --overwrite면 병합하고 파일 labeler로", () => {
    const otherLabeler = file(NEW_ONLY, { labeler: "  someone-else " });
    expect(importLabels(augmented(), otherLabeler, NO_OVERWRITE).report).toMatchObject({ conflict: 1, conflictQueryIds: ["qP"] });
    const forced = importLabels(augmented(), otherLabeler, { overwrite: true });
    expect(forced.report).toMatchObject({ overwritten: 1, imported: 1 });
    expect(forced.evalSet?.queries[0]?.labeler).toBe("someone-else");
    expect(forced.evalSet?.queries[0]?.labels).toHaveLength(5);
    // labeler는 trim 비교: 공백만 다른 같은 사람은 extended
    expect(importLabels(augmented(), file(NEW_ONLY, { labeler: " owner " }), NO_OVERWRITE).report).toMatchObject({ extended: 1 });
  });

  it("규칙 3: --overwrite이고 파일이 풀 전체를 덮으면 SP-2.1 통째 교체(풀 밖 기존 라벨 사라짐)", () => {
    const result = importLabels(augmented(), file([...OLD_POOL, ...NEW_ONLY]), { overwrite: true });
    expect(result.report).toMatchObject({ overwritten: 1, imported: 1, extended: 0 });
    expect(result.evalSet?.queries[0]?.labels.map((label) => label.itemId)).toEqual(["P1", "P2", "P3", "P4"]);
  });

  it("규칙 2: 기존 라벨 없는 보강 쿼리는 새 풀 전체가 있어야 imported", () => {
    const result = importLabels(augmented(), file([{ queryId: "qN", itemId: "N1", relevance: 2 }]), NO_OVERWRITE);
    expect(result.report).toMatchObject({ imported: 1, extended: 0, untouched: 1 });
    expect(result.evalSet?.queries[1]).toMatchObject({ labeler: "owner", labeledAt: "2026-12-17", labels: [{ itemId: "N1", relevance: 2 }] });
  });

  it("규칙 1: 기존 라벨 + 파일로도 풀을 다 덮지 못하면 partial", () => {
    const result = importLabels(augmented(), file([{ queryId: "qP", itemId: "P3", relevance: 1 }]), NO_OVERWRITE);
    expect(result.report).toMatchObject({ partial: 1, partialQueryIds: ["qP"], imported: 0 });
  });
});
