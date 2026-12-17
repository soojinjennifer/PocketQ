import { describe, expect, it } from "vitest";
import { loadFixtureCorpus } from "../../../test-support/syntheticNormalizedItem";
import { evalSetSchema } from "./evalSetSchema";
import { allocateEqual, buildCandidatePool, generateEvalDraft, poolTargets, type DraftOptions } from "./evalDraft";
import { validateEvalSet } from "./validateEvalSet";

const corpus = loadFixtureCorpus();
const options = (overrides: Partial<DraftOptions> = {}): DraftOptions => ({
  seed: "s1",
  size: 10,
  poolSize: 30,
  excludeFlags: [],
  evalSetVersion: "sp2-draft-s1",
  ...overrides,
});
const H_OBJ = "고등학교 1학년|객관식";
const H_SUB = "고등학교 1학년|주관식";
const M_OBJ = "중학교 1학년|객관식";
const M_SUB = "중학교 1학년|주관식";

describe("allocateEqual", () => {
  it("칸 키 정렬 순으로 균등 배분하고, 가용이 모자란 칸의 몫을 재분배한다", () => {
    const available = new Map([
      ["c", 5],
      ["a", 1],
      ["b", 5],
    ]);
    // 1회: base 3 → a=min(1,3)=1, b=3, c=3 (remaining 2) / 2회: 활성 b,c base 1 → b=4, c=4
    expect([...allocateEqual(available, 9).entries()]).toEqual([
      ["a", 1],
      ["b", 4],
      ["c", 4],
    ]);
    // 나머지(extra)는 앞 칸부터 +1: 1회 base 1, extra 2 → a=1, b=2, c=1 (remaining 1) / 2회 활성 b,c base 0, extra 1 → b=3
    expect([...allocateEqual(available, 5).entries()]).toEqual([
      ["a", 1],
      ["b", 3],
      ["c", 1],
    ]);
    expect([...allocateEqual(available, 100).values()]).toEqual([1, 5, 5]);
    expect([...allocateEqual(new Map(), 10).entries()]).toEqual([]);
  });
});

describe("poolTargets", () => {
  it("A = ceil(0.6P), C = max(1, floor(0.1P)), B = 나머지", () => {
    expect(poolTargets(30)).toEqual({ a: 18, b: 9, c: 3 });
    expect(poolTargets(10)).toEqual({ a: 6, b: 3, c: 1 });
    expect(poolTargets(3)).toEqual({ a: 2, b: 0, c: 1 });
  });
});

describe("generateEvalDraft", () => {
  it("층화 배분(손계산): size 10 → [3,3,2,2], size 13 → 재분배 [3,3,4,3]", () => {
    const ten = generateEvalDraft(corpus, options());
    expect(ten.summary.cells).toEqual([
      { cell: H_OBJ, available: 3, allocated: 3 },
      { cell: H_SUB, available: 3, allocated: 3 },
      { cell: M_OBJ, available: 4, allocated: 2 },
      { cell: M_SUB, available: 5, allocated: 2 },
    ]);
    expect(ten.evalSet.queries).toHaveLength(10);
    const thirteen = generateEvalDraft(corpus, options({ size: 13 }));
    expect(thirteen.summary.cells.map((cell) => cell.allocated)).toEqual([3, 3, 4, 3]);
    expect(thirteen.summary.warnings).toEqual([]);
  });

  it("problemText null(MISSING_PROBLEM) 문항은 항상 제외, size 초과면 전부 + 경고", () => {
    const all = generateEvalDraft(corpus, options({ size: 100 }));
    expect(all.summary.eligible).toBe(15);
    expect(all.summary.selected).toBe(15);
    expect(all.summary.warnings).toEqual(["SIZE_EXCEEDS_ELIGIBLE"]);
    expect(all.summary.excludedByReason).toEqual({ PROBLEM_TEXT_NULL: 1 });
    expect(all.evalSet.queries.some((query) => query.itemId === "SYN_EVAL_0015")).toBe(false);
  });

  it("exclude-flags는 쿼리 선택에만 적용되고 후보 풀은 전체 코퍼스", () => {
    const draft = generateEvalDraft(corpus, options({ size: 100, excludeFlags: ["NO_2022_STANDARD", "SHORT_STEM"] }));
    expect(draft.summary.excludedByReason).toEqual({ SHORT_STEM: 1, NO_2022_STANDARD: 1, PROBLEM_TEXT_NULL: 1 });
    expect(draft.summary.excludedTotal).toBe(3);
    expect(draft.evalSet.generator?.excludeFlags).toEqual(["SHORT_STEM", "NO_2022_STANDARD"]);
    const queryItems = draft.evalSet.queries.map((query) => query.itemId);
    expect(queryItems).not.toContain("SYN_EVAL_0013");
    expect(queryItems).not.toContain("SYN_EVAL_0014");
    const candidateItems = draft.evalSet.queries.flatMap((query) => (query.candidates ?? []).map((candidate) => candidate.itemId));
    expect(candidateItems).toContain("SYN_EVAL_0013");
  });

  it("같은 시드는 바이트 동일, 다른 시드는 다름", () => {
    const a = JSON.stringify(generateEvalDraft(corpus, options({ size: 4 })));
    expect(JSON.stringify(generateEvalDraft(corpus, options({ size: 4 })))).toBe(a);
    const others = ["s2", "s3", "s4", "s5"].map((seed) => JSON.stringify(generateEvalDraft(corpus, options({ size: 4, seed })).evalSet.queries));
    expect(others.some((other) => other !== JSON.stringify(JSON.parse(a).evalSet.queries))).toBe(true);
  });

  it("초안 형식: q-itemId, itemId 순, labels 빈 배열, labeler/labeledAt null, split 없음, 검증 통과", () => {
    const draft = generateEvalDraft(corpus, options({ size: 100 }));
    expect(evalSetSchema.parse(draft.evalSet)).toEqual(draft.evalSet);
    const ids = draft.evalSet.queries.map((query) => query.itemId);
    expect(ids).toEqual([...ids].sort());
    for (const query of draft.evalSet.queries) {
      expect(query.queryId).toBe(`q-${query.itemId}`);
      expect(query).toMatchObject({ labels: [], labeler: null, labeledAt: null });
      expect(query.split).toBeUndefined();
      expect((query.candidates ?? []).some((candidate) => candidate.itemId === query.itemId)).toBe(false);
      expect((query.candidates ?? []).length).toBeLessThanOrEqual(30);
    }
    const report = validateEvalSet(draft.evalSet, corpus);
    expect(report.ok).toBe(true);
    expect(report.counts.labeledQueries).toBe(0);
    expect(draft.evalSet.generator).toEqual({
      tool: "similar:eval-draft",
      seed: "s1",
      size: 100,
      poolSize: 30,
      excludeFlags: [],
      allocation: "equal-grade-type",
    });
  });

  it("1패스는 첫 2022 코드가 겹치지 않는 문항을 우선 고른다", () => {
    // 각 칸 1개씩: 4칸, 쿼리 코드가 최대한 다양해야 한다(중1 칸 두 개는 서로 다른 첫 코드).
    for (const seed of ["s1", "s2", "s3"]) {
      const draft = generateEvalDraft(corpus, options({ size: 4, seed }));
      const middle = draft.evalSet.queries.filter((query) => query.itemId <= "SYN_EVAL_0008" || query.itemId === "SYN_EVAL_0016");
      const firstCodes = middle.map((query) => corpus.byId.get(query.itemId)?.standards2022[0]?.code);
      expect(new Set(firstCodes).size).toBe(firstCodes.length);
    }
  });
});

describe("buildCandidatePool", () => {
  const query = corpus.byId.get("SYN_EVAL_0001");
  if (query === undefined) throw new Error("fixture");

  it("tier별 사유, 부족분 A→B 이월, C는 같은 학교급의 다른 영역", () => {
    const pool = buildCandidatePool(query, "q-SYN_EVAL_0001", corpus, "s1", 30);
    expect(pool).toEqual([
      { itemId: "SYN_EVAL_0002", reason: "SAME_STANDARD_CODE" },
      { itemId: "SYN_EVAL_0003", reason: "SAME_STANDARD_CODE" },
      { itemId: "SYN_EVAL_0004", reason: "SAME_AREA_KEY" },
      { itemId: "SYN_EVAL_0005", reason: "SAME_AREA_KEY" },
      { itemId: "SYN_EVAL_0006", reason: "CROSS_AREA_DISTRACTOR" },
      { itemId: "SYN_EVAL_0007", reason: "CROSS_AREA_DISTRACTOR" },
      { itemId: "SYN_EVAL_0008", reason: "SAME_STANDARD_CODE" },
      { itemId: "SYN_EVAL_0015", reason: "CROSS_AREA_DISTRACTOR" },
      { itemId: "SYN_EVAL_0016", reason: "SAME_AREA_KEY" },
    ]);
  });

  it("P=3이면 A 2개 + C 1개, 같은 시드면 같은 풀", () => {
    const pool = buildCandidatePool(query, "q-SYN_EVAL_0001", corpus, "s1", 3);
    expect(pool.filter((candidate) => candidate.reason === "SAME_STANDARD_CODE")).toHaveLength(2);
    expect(pool.filter((candidate) => candidate.reason === "CROSS_AREA_DISTRACTOR")).toHaveLength(1);
    expect(pool).toHaveLength(3);
    expect(buildCandidatePool(query, "q-SYN_EVAL_0001", corpus, "s1", 3)).toEqual(pool);
  });

  it("A가 비면 부족분이 B로 이월되고, 같은 학교급 후보가 없으면 C는 전체에서", () => {
    const noCode = corpus.byId.get("SYN_EVAL_0014");
    if (noCode === undefined) throw new Error("fixture");
    const pool = buildCandidatePool(noCode, "q-SYN_EVAL_0014", corpus, "s1", 10);
    // 코드/areaKey가 없으므로 A·B 후보 없음 → C 1개만(같은 고등학교 문항 중)
    expect(pool).toHaveLength(1);
    expect(pool[0]?.reason).toBe("CROSS_AREA_DISTRACTOR");
    expect(corpus.byId.get(pool[0]?.itemId ?? "")?.school).toBe("고등학교");
  });
});
