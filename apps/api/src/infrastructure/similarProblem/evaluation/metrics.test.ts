import { describe, expect, it } from "vitest";
import {
  hitAtKRel1,
  ndcgAtK,
  recallAtK,
  reciprocalRankAtK,
  relevanceOf,
  roundedMean,
  top1KeyMatch,
  unjudgedAtK,
  type QueryJudgments,
} from "./metrics";

function judge(queryItemId: string, labels: Record<string, number>): QueryJudgments {
  return { queryItemId, labels: new Map(Object.entries(labels)) };
}

// 손계산 상수: log2(3) = 1.5849625, log2(7) = 2.8073549, gain = 2^rel − 1 (rel 2 → 3, rel 1 → 1, rel 0 → 0).
describe("손계산 fixture", () => {
  it("Q1: 라벨 A=2,B=2,C=1,D=0, 런 [X,A,C,D,E,B]", () => {
    const j = judge("Q", { A: 2, B: 2, C: 1, D: 0 });
    const ranked = ["X", "A", "C", "D", "E", "B"];
    expect(recallAtK(ranked, j, 5)).toBe(0.5);
    expect(recallAtK(ranked, j, 10)).toBe(1);
    expect(reciprocalRankAtK(ranked, j)).toBe(0.5);
    expect(hitAtKRel1(ranked, j)).toBe(1);
    // DCG@5 = 3/log2(3) + 1/log2(4) = 2.3927893, IDCG@5 = 3 + 3/log2(3) + 1/2 = 5.3927893
    expect(ndcgAtK(ranked, j, 5)).toBeCloseTo(2.3927893 / 5.3927893, 6);
    expect(ndcgAtK(ranked, j, 5)).toBeCloseTo(0.443702, 6);
    // DCG@10 = 2.3927893 + 3/log2(7) = 3.4614109
    expect(ndcgAtK(ranked, j, 10)).toBeCloseTo(3.4614109 / 5.3927893, 6);
    expect(ndcgAtK(ranked, j, 10)).toBeCloseTo(0.641859, 6);
  });

  it("Q2: 라벨 P=1,Q=0, 런 [Q,R] → Recall/MRR 제외, nDCG@5 0, Hit 0", () => {
    const j = judge("self", { P: 1, Q: 0 });
    const ranked = ["Q", "R"];
    expect(recallAtK(ranked, j, 5)).toBeNull();
    expect(recallAtK(ranked, j, 10)).toBeNull();
    expect(reciprocalRankAtK(ranked, j)).toBeNull();
    expect(ndcgAtK(ranked, j, 5)).toBe(0);
    expect(hitAtKRel1(ranked, j)).toBe(0);
  });

  it("Q3: 라벨 S=2, 런에 없음(빈 결과) → 모든 지표 0", () => {
    const j = judge("self", { S: 2 });
    expect(recallAtK([], j, 5)).toBe(0);
    expect(recallAtK([], j, 10)).toBe(0);
    expect(ndcgAtK([], j, 5)).toBe(0);
    expect(ndcgAtK([], j, 10)).toBe(0);
    expect(reciprocalRankAtK([], j)).toBe(0);
    expect(hitAtKRel1([], j)).toBe(0);
    expect(top1KeyMatch(["9수01-01"], null, "self")).toBe(0);
  });

  it("Q4: 라벨 Z=2, 런 [Z] → Recall@5 = nDCG@5 = nDCG@10 = RR = 1", () => {
    const j = judge("self", { Z: 2 });
    expect(recallAtK(["Z"], j, 5)).toBe(1);
    expect(ndcgAtK(["Z"], j, 5)).toBe(1);
    expect(ndcgAtK(["Z"], j, 10)).toBe(1);
    expect(reciprocalRankAtK(["Z"], j)).toBe(1);
  });

  it("Q6: 라벨 전부 0 → nDCG/Recall/MRR/Hit 모두 제외(null)", () => {
    const j = judge("self", { A: 0, B: 0 });
    const ranked = ["A", "B"];
    expect(ndcgAtK(ranked, j, 5)).toBeNull();
    expect(recallAtK(ranked, j, 5)).toBeNull();
    expect(reciprocalRankAtK(ranked, j)).toBeNull();
    expect(hitAtKRel1(ranked, j)).toBeNull();
  });
});

describe("경계 규칙", () => {
  it("미라벨 결과와 자기 자신은 relevance 0", () => {
    const j = judge("self", { A: 2 });
    expect(relevanceOf("unlabeled", j)).toBe(0);
    expect(relevanceOf("self", judge("self", { self: 2 }))).toBe(0);
    expect(recallAtK(["self", "A"], j, 1)).toBe(0);
  });

  it("|R2| > k이면 Recall@k 최댓값이 1보다 작다(분모 |R2|)", () => {
    const labels: Record<string, number> = {};
    for (let i = 0; i < 6; i += 1) labels[`R${i}`] = 2;
    const j = judge("self", labels);
    expect(recallAtK(["R0", "R1", "R2", "R3", "R4"], j, 5)).toBeCloseTo(5 / 6, 12);
  });

  it("MRR@10은 10위 밖의 rel-2를 세지 않는다", () => {
    const ranked = Array.from({ length: 10 }, (_, i) => `N${i}`).concat("A");
    expect(reciprocalRankAtK(ranked, judge("self", { A: 2 }))).toBe(0);
    expect(reciprocalRankAtK(["N", "N2", "A"], judge("self", { A: 2 }))).toBeCloseTo(1 / 3, 12);
  });

  it("top1KeyMatch: 공유 1, 비공유 0, 1위가 자기 자신 0, 쿼리 키 없음 null", () => {
    expect(top1KeyMatch(["a"], { itemId: "x", keys: ["b", "a"] }, "self")).toBe(1);
    expect(top1KeyMatch(["a"], { itemId: "x", keys: ["b"] }, "self")).toBe(0);
    expect(top1KeyMatch(["a"], { itemId: "self", keys: ["a"] }, "self")).toBe(0);
    expect(top1KeyMatch([], { itemId: "x", keys: ["a"] }, "self")).toBeNull();
  });

  it("roundedMean: 6자리 반올림, 빈 배열 null", () => {
    expect(roundedMean([])).toBeNull();
    expect(roundedMean([0.5, 0, 1])).toBe(0.5);
    expect(roundedMean([1, 1, 0])).toBe(0.666667);
  });
});

describe("unjudgedAtK(SP-2.2, 손계산)", () => {
  it("자기 자신·라벨 0도 판정됨, 분모 = min(k, 결과 수)", () => {
    const j = judge("Q", { A: 2, B: 0 });
    // [Q(자기 자신=판정), A(판정), X(미판정), B(라벨 0=판정)] → 1/4
    expect(unjudgedAtK(["Q", "A", "X", "B"], j, 5)).toBe(0.25);
    expect(unjudgedAtK(["Q", "A", "X", "B"], j, 10)).toBe(0.25);
  });

  it("결과가 없으면 null(평균 제외), 라벨이 없으면 1", () => {
    expect(unjudgedAtK([], judge("Q", { A: 2 }), 5)).toBeNull();
    const twelve = Array.from({ length: 12 }, (_, index) => `I${index}`);
    expect(unjudgedAtK(twelve, judge("Q", {}), 5)).toBe(1);
    expect(unjudgedAtK(twelve, judge("Q", {}), 10)).toBe(1);
  });

  it("[A,X,Y,Z,W,B,V](라벨 A,B) → @5 = 4/5, @10 = 5/7(빈자리는 세지 않음)", () => {
    const j = judge("Q", { A: 1, B: 2 });
    const ranked = ["A", "X", "Y", "Z", "W", "B", "V"];
    expect(unjudgedAtK(ranked, j, 5)).toBe(0.8);
    expect(unjudgedAtK(ranked, j, 10)).toBeCloseTo(5 / 7, 12);
    expect(roundedMean([unjudgedAtK(ranked, j, 10) ?? 0])).toBe(0.714286);
  });
});
