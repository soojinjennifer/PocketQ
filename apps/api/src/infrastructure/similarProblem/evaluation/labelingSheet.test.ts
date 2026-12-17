import { describe, expect, it } from "vitest";
import { loadFixtureCorpus } from "../../../test-support/syntheticNormalizedItem";
import { generateEvalDraft } from "./evalDraft";
import { renderLabelingSheet } from "./labelingSheet";

const corpus = loadFixtureCorpus();
const draft = generateEvalDraft(corpus, { seed: "s1", size: 6, poolSize: 10, excludeFlags: [], evalSetVersion: "sp2-draft-s1" });

describe("renderLabelingSheet", () => {
  const sheet = renderLabelingSheet(draft.evalSet, corpus, "s1");

  it("라벨 기준과 모든 queryId, 후보마다 빈 relevance 칸", () => {
    expect(sheet).toContain("## 라벨 기준");
    expect(sheet).toContain("`2` = 유사");
    for (const query of draft.evalSet.queries) expect(sheet).toContain(`## ${query.queryId}\n`);
    const candidateCount = draft.evalSet.queries.reduce((sum, query) => sum + (query.candidates ?? []).length, 0);
    expect(sheet.match(/^ {3}- relevance: $/gm)).toHaveLength(candidateCount);
    expect(sheet.endsWith("\n")).toBe(true);
  });

  it("후보 선정 사유(reason)는 숨기고 2022 코드는 보여 준다", () => {
    expect(sheet).not.toMatch(/SAME_STANDARD_CODE|SAME_AREA_KEY|CROSS_AREA_DISTRACTOR/);
    expect(sheet).toContain("2022 코드: 9수01-01");
  });

  it("같은 시드면 같은 시트", () => {
    expect(renderLabelingSheet(draft.evalSet, corpus, "s1")).toBe(sheet);
  });
});
