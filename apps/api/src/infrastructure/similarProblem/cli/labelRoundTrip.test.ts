import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EVAL_FIXTURE_CORPUS } from "../../../test-support/syntheticNormalizedItem";
import type { LabelingPageData } from "../evaluation/labelingPageData";
import { labelsFileSchema } from "../evaluation/labelsFileSchema";
import { runBaseline } from "./baseline";
import { runEvalDraft } from "./eval-draft";
import { runEvalValidate } from "./eval-validate";
import { runLabelHtml } from "./label-html";
import { runLabelImport } from "./label-import";
import { runScore } from "./score";

/**
 * SP-2.1 왕복: 초안 → 라벨링 HTML → (페이지 코어로) 라벨 → 내보내기 → 가져오기 → 검증 → 베이스라인 → 채점(SCORED)
 * → 재가져오기 unchanged → 다른 값 conflict → --overwrite 교체. 합성 코퍼스만 쓴다.
 */
const CLIENT_JS = readFileSync(new URL("../evaluation/labelingPage/labelingPage.client.js", import.meta.url), "utf-8");

interface CoreState {
  labeler: string;
  labels: Record<string, Record<string, number>>;
  currentQueryId: string | null;
}
interface Core {
  emptyState(data: LabelingPageData): CoreState;
  setLabel(state: CoreState, data: LabelingPageData, queryId: string, itemId: string, relevance: number): CoreState;
  buildLabelsExport(state: CoreState, data: LabelingPageData, iso: string): unknown;
}
const core = vm.runInNewContext(`${CLIENT_JS}\n;LabelingCore;`, {}) as Core;
const silent = (): void => undefined;

function pageData(html: string): LabelingPageData {
  const match = /<script type="application\/json" id="labeling-data">([\s\S]*?)<\/script>/.exec(html);
  return JSON.parse(match?.[1] ?? "null") as LabelingPageData;
}

function exportFile(data: LabelingPageData, relevanceFor: (queryIndex: number, candidateIndex: number) => number): string {
  let state: CoreState = { ...core.emptyState(data), labeler: "owner" };
  data.queries.forEach((query, queryIndex) => {
    // 쿼리 0·1은 전부, 쿼리 2는 후보 1개만(부분) 라벨한다.
    const take = queryIndex <= 1 ? query.candidateItemIds.length : queryIndex === 2 ? 1 : 0;
    query.candidateItemIds.slice(0, take).forEach((itemId, candidateIndex) => {
      state = core.setLabel(state, data, query.queryId, itemId, relevanceFor(queryIndex, candidateIndex));
    });
  });
  const exported: unknown = JSON.parse(JSON.stringify(core.buildLabelsExport(state, data, "2026-12-17T00:00:00.000Z")));
  return `${JSON.stringify(labelsFileSchema.parse(exported), null, 2)}\n`;
}

describe("SP-2.1 라벨 왕복", () => {
  let tempRoot: string;
  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), "sp21-roundtrip-"));
  });
  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it("초안 → HTML → 내보내기 → 가져오기 → 검증 → 베이스라인 → SCORED → 멱등/충돌/덮어쓰기", () => {
    const file = (name: string): string => path.join(tempRoot, name);
    expect(
      runEvalDraft(
        { corpus: EVAL_FIXTURE_CORPUS, out: file("draft.json"), sheet: null, seed: "s1", size: 6, poolSize: 10, excludeFlags: [], evalSetVersion: "sp2-draft-s1" },
        silent,
      ).exitCode,
    ).toBe(0);
    expect(runLabelHtml({ evalSet: file("draft.json"), corpus: EVAL_FIXTURE_CORPUS, out: file("labeling.html"), seed: null }, silent).exitCode).toBe(0);
    const data = pageData(readFileSync(file("labeling.html"), "utf-8"));
    expect(data.queries.length).toBe(6);

    writeFileSync(file("labels.json"), exportFile(data, (q, c) => (q === 0 && c === 0 ? 2 : (q + c) % 3)));
    const importLines: string[] = [];
    const imported = runLabelImport(
      { evalSet: file("draft.json"), labels: file("labels.json"), corpus: EVAL_FIXTURE_CORPUS, out: file("labeled.json"), overwrite: false },
      (m) => importLines.push(m),
    );
    expect(imported.exitCode).toBe(0);
    expect(imported.report).toMatchObject({ imported: 2, partial: 1, untouched: 3, conflict: 0 });
    expect(importLines.join("\n")).not.toContain("합성");

    const validation = runEvalValidate({ corpus: EVAL_FIXTURE_CORPUS, evalSet: file("labeled.json"), report: null }, silent);
    expect(validation.exitCode).toBe(0);
    expect(validation.report?.errors).toEqual([]);
    expect(validation.report?.counts.labeledQueries).toBe(2);

    expect(
      runBaseline(
        { method: "standard-match", corpus: EVAL_FIXTURE_CORPUS, evalSet: file("labeled.json"), out: file("run.json"), depth: 100, restrictArea: false, runId: null },
        silent,
      ).exitCode,
    ).toBe(0);
    const score = runScore({ corpus: EVAL_FIXTURE_CORPUS, evalSet: file("labeled.json"), run: file("run.json"), out: file("score.json") }, silent);
    expect(score.exitCode).toBe(0);
    expect(score.report?.config.status).toBe("SCORED");
    expect(score.report?.counts.labeledQueries).toBe(2);

    const again = runLabelImport(
      { evalSet: file("labeled.json"), labels: file("labels.json"), corpus: EVAL_FIXTURE_CORPUS, out: file("again.json"), overwrite: false },
      silent,
    );
    expect(again.report).toMatchObject({ imported: 0, unchanged: 2, conflict: 0 });
    expect(readFileSync(file("again.json"), "utf-8")).toBe(readFileSync(file("labeled.json"), "utf-8"));

    writeFileSync(file("labels2.json"), exportFile(data, () => 1));
    const conflict = runLabelImport(
      { evalSet: file("labeled.json"), labels: file("labels2.json"), corpus: EVAL_FIXTURE_CORPUS, out: file("conflict.json"), overwrite: false },
      silent,
    );
    expect(conflict.report).toMatchObject({ imported: 0, conflict: 2 });
    expect(readFileSync(file("conflict.json"), "utf-8")).toBe(readFileSync(file("labeled.json"), "utf-8"));
    const overwrite = runLabelImport(
      { evalSet: file("labeled.json"), labels: file("labels2.json"), corpus: EVAL_FIXTURE_CORPUS, out: file("overwrite.json"), overwrite: true },
      silent,
    );
    expect(overwrite.report).toMatchObject({ imported: 2, overwritten: 2, conflict: 0, relevanceDistribution: { "0": 0, "2": 0 } });
    const overwritten = JSON.parse(readFileSync(file("overwrite.json"), "utf-8")) as { queries: { labels: { relevance: number }[] }[] };
    const relevances = overwritten.queries.flatMap((query) => query.labels.map((label) => label.relevance));
    expect(relevances.length).toBeGreaterThan(0);
    expect(relevances.every((value) => value === 1)).toBe(true);
  });
});
