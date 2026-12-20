import { describe, expect, it } from "vitest";
import { loadFixtureCorpus } from "../../../test-support/syntheticNormalizedItem";
import { generateEvalDraft } from "./evalDraft";
import { LABELING_PAGE_VERSION, buildLabelingPageData } from "./labelingPageData";
import { blindCandidateOrder, renderLabelingSheet } from "./labelingSheet";
import { LABELS_SCHEMA_VERSION } from "./labelsFileSchema";

const corpus = loadFixtureCorpus();
const draft = generateEvalDraft(corpus, { seed: "s1", size: 6, poolSize: 10, excludeFlags: [], evalSetVersion: "sp2-draft-s1" }).evalSet;

/** SP-2 Markdown 시트에서 쿼리별 후보 itemId 순서를 읽는다. */
function sheetCandidateOrder(sheet: string): Map<string, string[]> {
  const result = new Map<string, string[]>();
  for (const section of sheet.split(/^## /m).slice(1)) {
    const queryId = section.split("\n")[0] ?? "";
    if (queryId === "라벨 기준") continue;
    result.set(queryId, [...section.matchAll(/^\d+\. itemId: (.+)$/gm)].map((match) => match[1] ?? ""));
  }
  return result;
}

describe("buildLabelingPageData", () => {
  const data = buildLabelingPageData(draft, corpus, "s1");

  it("버전·키 순서·쿼리 순서", () => {
    expect(Object.keys(data)).toEqual([
      "pageVersion",
      "labelsSchemaVersion",
      "evalSetVersion",
      "corpusParserVersion",
      "acceptedPreviousVersions",
      "guide",
      "queries",
      "items",
    ]);
    expect(data.pageVersion).toBe(LABELING_PAGE_VERSION);
    expect(data.labelsSchemaVersion).toBe(LABELS_SCHEMA_VERSION);
    expect(data.evalSetVersion).toBe("sp2-draft-s1");
    expect(data.corpusParserVersion).toBe("sp1-v1");
    expect(data.acceptedPreviousVersions).toEqual([]);
    expect(data.queries.map((query) => query.queryId)).toEqual(draft.queries.map((query) => query.queryId));
    expect(data.guide.relevance.map((entry) => [entry.value, entry.label])).toEqual([
      [2, "유사"],
      [1, "관련"],
      [0, "아님"],
    ]);
  });

  it("후보 순서는 SP-2 시트의 블라인드 순서와 같다", () => {
    const sheetOrder = sheetCandidateOrder(renderLabelingSheet(draft, corpus, "s1"));
    expect(sheetOrder.size).toBe(draft.queries.length);
    for (const query of data.queries) {
      expect(query.candidateItemIds).toEqual(sheetOrder.get(query.queryId));
      const source = draft.queries.find((candidate) => candidate.queryId === query.queryId);
      expect(query.candidateItemIds).toEqual(blindCandidateOrder(source ?? { queryId: "", candidates: [] }, "s1"));
      expect([...query.candidateItemIds].sort()).toEqual((source?.candidates ?? []).map((candidate) => candidate.itemId).sort());
    }
    expect(buildLabelingPageData(draft, corpus, "s2").queries).not.toEqual(data.queries);
  });

  it("reason·오답 선지는 넣지 않고, 참조된 문항만 중복 없이 itemId 순", () => {
    const text = JSON.stringify(data);
    expect(text).not.toMatch(/SAME_STANDARD_CODE|SAME_AREA_KEY|CROSS_AREA_DISTRACTOR|reason|wrongChoice/);
    const referenced = new Set(data.queries.flatMap((query) => [query.itemId, ...query.candidateItemIds]));
    const ids = data.items.map((item) => item.itemId);
    expect(ids).toEqual([...referenced].sort());
    expect(new Set(ids).size).toBe(ids.length);
    expect(Object.keys(data.items[0] ?? {})).toEqual([
      "itemId",
      "grade",
      "problemType",
      "difficulty",
      "codes2022",
      "problemText",
      "answerText",
      "solutionText",
    ]);
    const first = data.items[0];
    const source = corpus.byId.get(first?.itemId ?? "");
    expect(first?.problemText).toBe(source?.problemText);
    expect(first?.grade).toBe("중학교 1학년");
  });

  it("결정적(같은 입력 → 같은 데이터)", () => {
    expect(JSON.stringify(buildLabelingPageData(draft, corpus, "s1"))).toBe(JSON.stringify(data));
  });
});
