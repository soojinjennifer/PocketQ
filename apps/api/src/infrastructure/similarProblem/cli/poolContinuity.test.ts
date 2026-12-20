import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EVAL_FIXTURE_CORPUS } from "../../../test-support/syntheticNormalizedItem";
import { evalSetSchema } from "../evaluation/evalSetSchema";
import type { LabelingPageData } from "../evaluation/labelingPageData";
import { labelsFileSchema } from "../evaluation/labelsFileSchema";
import { runBaseline } from "./baseline";
import { runEvalAugment } from "./eval-augment";
import { runEvalDraft } from "./eval-draft";
import { runEvalValidate } from "./eval-validate";
import { runLabelHtml } from "./label-html";
import { runLabelImport } from "./label-import";
import { runScore } from "./score";

/**
 * SP-2.2 오너 연속성 왕복(합성 코퍼스만): 옛 페이지에서 쿼리 1 라벨(자동 저장 + 내보내기) → 가져오기 → 베이스라인 2종
 * → eval-augment(depth 10) → 새 페이지 → 옛 자동 저장 이관(새 후보만 미라벨) → 나머지 라벨 → 내보내기 → 가져오기(extended)
 * → 검증(LABELS_DO_NOT_COVER_POOL 0) → 채점 SCORED, 풀링에 쓴 런의 unjudgedAt10 = 0(보강 전 > 0).
 */
const CLIENT_JS = readFileSync(new URL("../evaluation/labelingPage/labelingPage.client.js", import.meta.url), "utf-8");

interface CoreState {
  labeler: string;
  labels: Record<string, Record<string, number>>;
  currentQueryId: string | null;
}
interface CoreParseResult {
  ok: boolean;
  state?: CoreState;
  droppedEntries: number;
  fromVersion?: string;
}
interface Core {
  emptyState(data: LabelingPageData): CoreState;
  setLabel(state: CoreState, data: LabelingPageData, queryId: string, itemId: string, relevance: number): CoreState;
  getLabel(state: CoreState, queryId: string, itemId: string): number | null;
  isQueryComplete(state: CoreState, query: LabelingPageData["queries"][number]): boolean;
  progress(state: CoreState, data: LabelingPageData): { completedQueries: number; labeledCandidates: number };
  firstUnfinishedIndex(state: CoreState, data: LabelingPageData): number;
  buildLabelsExport(state: CoreState, data: LabelingPageData, iso: string): unknown;
  serializeAutosave(state: CoreState, data: LabelingPageData): string;
  parseAutosave(text: string, data: LabelingPageData, sourceVersion?: string): CoreParseResult;
  autosaveSourceVersions(data: LabelingPageData): string[];
  storageKey(evalSetVersion: string): string;
}
const core = vm.runInNewContext(`${CLIENT_JS}\n;LabelingCore;`, {}) as Core;
const silent = (): void => undefined;

function pageData(html: string): LabelingPageData {
  const match = /<script type="application\/json" id="labeling-data">([\s\S]*?)<\/script>/.exec(html);
  return JSON.parse(match?.[1] ?? "null") as LabelingPageData;
}

function exportText(state: CoreState, data: LabelingPageData, iso: string): string {
  const exported: unknown = JSON.parse(JSON.stringify(core.buildLabelsExport(state, data, iso)));
  return `${JSON.stringify(labelsFileSchema.parse(exported), null, 2)}\n`;
}

describe("SP-2.2 풀링 보강 오너 연속성", () => {
  let tempRoot: string;
  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), "sp22-continuity-"));
  });
  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it("옛 페이지 라벨 → 보강 → 새 페이지 이관 → 완료 → 가져오기(extended) → 검증 → SCORED, unjudgedAt10 0", () => {
    const file = (name: string): string => path.join(tempRoot, name);
    const corpus = EVAL_FIXTURE_CORPUS;
    expect(
      runEvalDraft(
        { corpus, out: file("draft.json"), sheet: null, seed: "s1", size: 3, poolSize: 3, excludeFlags: [], evalSetVersion: "sp2-draft-c1" },
        silent,
      ).exitCode,
    ).toBe(0);
    expect(runLabelHtml({ evalSet: file("draft.json"), corpus, out: file("old.html"), seed: null }, silent).exitCode).toBe(0);
    const oldData = pageData(readFileSync(file("old.html"), "utf-8"));
    expect(oldData.acceptedPreviousVersions).toEqual([]);
    const target = oldData.queries[0];
    if (target === undefined) throw new Error("쿼리 없음");

    // 옛 페이지: 쿼리 1 전부 라벨 → 자동 저장 + 내보내기
    let oldState: CoreState = { ...core.emptyState(oldData), labeler: "owner" };
    target.candidateItemIds.forEach((itemId, index) => {
      oldState = core.setLabel(oldState, oldData, target.queryId, itemId, index % 3);
    });
    const oldAutosave = core.serializeAutosave(oldState, oldData);
    writeFileSync(file("labels-old.json"), exportText(oldState, oldData, "2026-12-18T00:00:00.000Z"));
    const firstImport = runLabelImport(
      { evalSet: file("draft.json"), labels: file("labels-old.json"), corpus, out: file("labeled.json"), overwrite: false },
      silent,
    );
    expect(firstImport.report).toMatchObject({ imported: 1, untouched: 2 });

    // 베이스라인 2종 → 보강
    const runs = [file("run-std.json"), file("run-lex.json")];
    expect(
      runBaseline({ method: "standard-match", corpus, evalSet: file("labeled.json"), out: runs[0] ?? "", depth: 100, restrictArea: false, runId: null }, silent)
        .exitCode,
    ).toBe(0);
    expect(
      runBaseline({ method: "lexical", corpus, evalSet: file("labeled.json"), out: runs[1] ?? "", depth: 100, restrictArea: false, runId: null }, silent).exitCode,
    ).toBe(0);
    const before = runs.map((run, index) => runScore({ corpus, evalSet: file("labeled.json"), run, out: file(`score-before-${index}.json`) }, silent));
    for (const score of before) expect(score.report?.overall.unjudgedAt10.mean ?? 0).toBeGreaterThan(0);

    const augment = runEvalAugment(
      { evalSet: file("labeled.json"), corpus, runs, out: file("pooled.json"), depth: 10, evalSetVersion: null, report: null },
      silent,
    );
    expect(augment.exitCode).toBe(0);
    expect(augment.report?.labeledQueriesNoLongerCovering.queryIds).toEqual([target.queryId]);
    const pooled = evalSetSchema.parse(JSON.parse(readFileSync(file("pooled.json"), "utf-8")));
    expect(pooled.evalSetVersion).toBe("sp2-draft-c1.p1");

    // 새 페이지: reason·runId·계보 세부 없음, 이전 버전만 노출
    expect(runLabelHtml({ evalSet: file("pooled.json"), corpus, out: file("new.html"), seed: null }, silent).exitCode).toBe(0);
    const newHtml = readFileSync(file("new.html"), "utf-8");
    expect(newHtml).not.toMatch(/RETRIEVED_TOP_K|SAME_STANDARD_CODE|"reason"|augmentations|standard-match-v1|lexical-tfidf-v1|fromEvalSetVersion/);
    const newData = pageData(newHtml);
    expect(newData.acceptedPreviousVersions).toEqual(["sp2-draft-c1"]);
    const newTarget = newData.queries[0];
    if (newTarget === undefined) throw new Error("쿼리 없음");
    expect(newTarget.candidateItemIds.length).toBeGreaterThan(target.candidateItemIds.length);
    // 보강 안 된 쿼리의 블라인드 순서는 그대로다(후보가 늘지 않은 쿼리).
    newData.queries.forEach((query, index) => {
      const old = oldData.queries[index];
      if (old !== undefined && old.candidateItemIds.length === query.candidateItemIds.length) expect(query.candidateItemIds).toEqual(old.candidateItemIds);
    });

    // 이전 키 이관: 현재 키 → 이전 버전 순으로 찾고, 옛 라벨은 유지·새 후보는 미라벨
    expect(core.autosaveSourceVersions(newData)).toEqual(["sp2-draft-c1.p1", "sp2-draft-c1"]);
    expect(core.storageKey("sp2-draft-c1")).not.toBe(core.storageKey(newData.evalSetVersion));
    const migrated = core.parseAutosave(oldAutosave, newData, "sp2-draft-c1");
    expect(migrated).toMatchObject({ ok: true, droppedEntries: 0, fromVersion: "sp2-draft-c1" });
    let state = migrated.state ?? core.emptyState(newData);
    expect(core.isQueryComplete(state, newTarget)).toBe(false);
    expect(core.progress(state, newData).labeledCandidates).toBe(target.candidateItemIds.length);
    expect(core.firstUnfinishedIndex(state, newData)).toBe(0);
    const added = newTarget.candidateItemIds.filter((itemId) => core.getLabel(state, newTarget.queryId, itemId) === null);
    expect(added.length).toBe(newTarget.candidateItemIds.length - target.candidateItemIds.length);
    expect([...added].sort()).toEqual(newTarget.candidateItemIds.filter((itemId) => !target.candidateItemIds.includes(itemId)).sort());
    for (const itemId of added) state = core.setLabel(state, newData, newTarget.queryId, itemId, 1);
    expect(core.isQueryComplete(state, newTarget)).toBe(true);

    // 새 내보내기 → 가져오기(extended) → 검증 → 채점
    writeFileSync(file("labels-new.json"), exportText(state, newData, "2026-12-20T00:00:00.000Z"));
    const lines: string[] = [];
    const finalImport = runLabelImport(
      { evalSet: file("pooled.json"), labels: file("labels-new.json"), corpus, out: file("final.json"), overwrite: false },
      (m) => lines.push(m),
    );
    expect(finalImport.exitCode).toBe(0);
    expect(finalImport.report).toMatchObject({ imported: 1, extended: 1, extendedQueryIds: [target.queryId], conflict: 0 });
    expect(lines).toContain("extended=1 labelsEvalSetVersion=sp2-draft-c1.p1 lineage=same");

    // 옛 파일을 보강 평가셋에 가져오면 계보로 받되 쿼리 1은 partial, 출력 = 입력(라벨을 잃지 않음)
    const oldLines: string[] = [];
    const oldIntoPooled = runLabelImport(
      { evalSet: file("pooled.json"), labels: file("labels-old.json"), corpus, out: file("old-into-pooled.json"), overwrite: false },
      (m) => oldLines.push(m),
    );
    expect(oldIntoPooled.report).toMatchObject({ partial: 1, partialQueryIds: [target.queryId], acceptedViaLineage: true, imported: 0 });
    expect(oldLines.some((line) => line.startsWith("[WARN] LABELS_FROM_PREVIOUS_VERSION sp2-draft-c1"))).toBe(true);
    expect(readFileSync(file("old-into-pooled.json"), "utf-8")).toBe(readFileSync(file("pooled.json"), "utf-8"));

    const validation = runEvalValidate({ corpus, evalSet: file("final.json"), report: null }, silent);
    expect(validation.report?.errors).toEqual([]);
    expect(validation.report?.labeledQueriesNotCoveringPool).toEqual([]);
    expect(validation.report?.warnings.filter((warning) => warning.code === "LABELS_DO_NOT_COVER_POOL")).toEqual([]);
    for (const [index, run] of runs.entries()) {
      const score = runScore({ corpus, evalSet: file("final.json"), run, out: file(`score-after-${index}.json`) }, silent);
      expect(score.exitCode).toBe(0);
      expect(score.report?.config.status).toBe("SCORED");
      expect(score.report?.overall.unjudgedAt10).toEqual({ mean: 0, n: 1 });
      expect(score.report?.overall.unjudgedAt5).toEqual({ mean: 0, n: 1 });
    }
  });
});

