import { describe, expect, it } from "vitest";
import { LABELS_SCHEMA_VERSION, labelsFileSchema } from "./labelsFileSchema";

const valid = {
  schemaVersion: LABELS_SCHEMA_VERSION,
  evalSetVersion: "sp2-draft-s1",
  labeler: "owner",
  exportedAt: "2026-12-17T00:00:00.000Z",
  entries: [{ queryId: "q-SYN_EVAL_0001", itemId: "SYN_EVAL_0002", relevance: 2 }],
};

describe("labelsFileSchema", () => {
  it("정상 파일 통과(라벨러는 trim)", () => {
    expect(labelsFileSchema.parse(valid)).toEqual(valid);
    expect(labelsFileSchema.parse({ ...valid, labeler: "  owner  " }).labeler).toBe("owner");
    expect(labelsFileSchema.parse({ ...valid, entries: [] }).entries).toEqual([]);
  });

  it("strict: 알 수 없는 키 거부(최상위·항목)", () => {
    expect(labelsFileSchema.safeParse({ ...valid, extra: 1 }).success).toBe(false);
    expect(
      labelsFileSchema.safeParse({ ...valid, entries: [{ queryId: "q1", itemId: "a", relevance: 1, note: "x" }] }).success,
    ).toBe(false);
  });

  it("schemaVersion/queryId/itemId 형식", () => {
    expect(labelsFileSchema.safeParse({ ...valid, schemaVersion: "sp2-labels-v2" }).success).toBe(false);
    expect(labelsFileSchema.safeParse({ ...valid, evalSetVersion: "" }).success).toBe(false);
    expect(labelsFileSchema.safeParse({ ...valid, entries: [{ queryId: "q 1", itemId: "a", relevance: 1 }] }).success).toBe(false);
    expect(labelsFileSchema.safeParse({ ...valid, entries: [{ queryId: "q1", itemId: "", relevance: 1 }] }).success).toBe(false);
    expect(labelsFileSchema.safeParse({ ...valid, entries: [{ queryId: "q1", itemId: "a", relevance: "1" }] }).success).toBe(false);
  });

  it("relevance 범위는 스키마가 아니라 가져오기 단계가 본다", () => {
    expect(labelsFileSchema.safeParse({ ...valid, entries: [{ queryId: "q1", itemId: "a", relevance: 1.5 }] }).success).toBe(true);
  });

  it("exportedAt: Z 형식만(소수초 허용), 오프셋·날짜만 거부", () => {
    for (const ok of ["2026-12-17T00:00:00.000Z", "2026-12-17T00:00:00Z", "2026-12-17T23:59:59.123456Z"]) {
      expect(labelsFileSchema.safeParse({ ...valid, exportedAt: ok }).success).toBe(true);
    }
    for (const bad of ["2026-12-17", "2026-12-17T09:00:00+09:00", "2026-12-17 00:00:00Z", "not-a-date"]) {
      expect(labelsFileSchema.safeParse({ ...valid, exportedAt: bad }).success).toBe(false);
    }
  });

  it("labeler: 공백뿐·101자 거부, 100자 허용", () => {
    expect(labelsFileSchema.safeParse({ ...valid, labeler: "   " }).success).toBe(false);
    expect(labelsFileSchema.safeParse({ ...valid, labeler: "a".repeat(101) }).success).toBe(false);
    expect(labelsFileSchema.safeParse({ ...valid, labeler: "a".repeat(100) }).success).toBe(true);
  });
});
