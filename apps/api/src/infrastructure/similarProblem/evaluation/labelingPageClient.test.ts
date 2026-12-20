import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import type { LabelingPageData } from "./labelingPageData";
import { labelsFileSchema } from "./labelsFileSchema";

/** 페이지 JS의 순수 코어(LabelingCore)를 vm으로 실행해 검사한다(DOM 없음 → boot는 건너뜀). */
const CLIENT_JS = readFileSync(new URL("./labelingPage/labelingPage.client.js", import.meta.url), "utf-8");

interface CoreState {
  labeler: string;
  labels: Record<string, Record<string, number>>;
  currentQueryId: string | null;
}
interface CoreParseResult {
  ok: boolean;
  state?: CoreState;
  error?: string;
  droppedEntries: number;
  fromVersion?: string;
}
interface LabelingCoreApi {
  isAcceptedVersion(data: LabelingPageData, version: unknown): boolean;
  autosaveSourceVersions(data: LabelingPageData): string[];
  indexData(data: LabelingPageData): { items: Map<string, unknown>; queries: Map<string, { index: number; pool: Set<string> }> };
  emptyState(data: LabelingPageData): CoreState;
  setLabel(state: CoreState, data: LabelingPageData, queryId: string, itemId: string, relevance: unknown): CoreState;
  clearLabel(state: CoreState, data: LabelingPageData, queryId: string, itemId: string): CoreState;
  getLabel(state: CoreState, queryId: string, itemId: string): number | null;
  labeledCount(state: CoreState, query: LabelingPageData["queries"][number]): number;
  isQueryComplete(state: CoreState, query: LabelingPageData["queries"][number]): boolean;
  progress(state: CoreState, data: LabelingPageData): unknown;
  firstUnfinishedIndex(state: CoreState, data: LabelingPageData): number;
  buildLabelsExport(state: CoreState, data: LabelingPageData, iso: string): unknown;
  parseLabelsImport(text: string, data: LabelingPageData): CoreParseResult;
  serializeAutosave(state: CoreState, data: LabelingPageData): string;
  parseAutosave(text: string, data: LabelingPageData, sourceVersion?: string): CoreParseResult;
  storageKey(evalSetVersion: string): string;
  exportFileName(evalSetVersion: string, iso: string): string;
}

const core = vm.runInNewContext(`${CLIENT_JS}\n;LabelingCore;`, {}) as LabelingCoreApi;

/** vm 컨텍스트 객체를 일반 JSON 값으로 바꾼다. */
function plain(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value)) as unknown;
}

const data: LabelingPageData = {
  pageVersion: "sp2-labeling-page-v2",
  labelsSchemaVersion: "sp2-labels-v1",
  evalSetVersion: "sp2-test v/1",
  corpusParserVersion: "sp1-v1",
  acceptedPreviousVersions: [],
  guide: { intro: [], relevance: [] },
  queries: [
    { queryId: "q2", itemId: "Q2", candidateItemIds: ["c3", "c1", "c2"] },
    { queryId: "q1", itemId: "Q1", candidateItemIds: ["c5", "c4"] },
    { queryId: "q0", itemId: "Q0", candidateItemIds: [] },
  ],
  items: [],
};

function labelAll(state: CoreState, queryIndex: number, relevance: number): CoreState {
  const query = data.queries[queryIndex];
  let next = state;
  for (const itemId of query?.candidateItemIds ?? []) next = core.setLabel(next, data, query?.queryId ?? "", itemId, relevance);
  return next;
}

describe("labelingPage.client.js", () => {
  it("문법 검사(vm.Script)와 코어 노출", () => {
    expect(() => new vm.Script(CLIENT_JS)).not.toThrow();
    expect(Object.keys(core).sort()).toEqual(
      [
        "autosaveSourceVersions",
        "buildLabelsExport",
        "clearLabel",
        "emptyState",
        "exportFileName",
        "firstUnfinishedIndex",
        "getLabel",
        "indexData",
        "isAcceptedVersion",
        "isQueryComplete",
        "labeledCount",
        "parseAutosave",
        "parseLabelsImport",
        "progress",
        "serializeAutosave",
        "setLabel",
        "storageKey",
      ].sort(),
    );
  });

  it("indexData / emptyState", () => {
    const index = core.indexData(data);
    expect(index.queries.get("q1")?.index).toBe(1);
    expect(index.queries.get("q2")?.pool.has("c1")).toBe(true);
    expect(plain(core.emptyState(data))).toEqual({ labeler: "", labels: {}, currentQueryId: "q2" });
    expect(plain(core.emptyState({ ...data, queries: [] }))).toEqual({ labeler: "", labels: {}, currentQueryId: null });
  });

  it("setLabel/clearLabel: 풀 밖·잘못된 값은 무시, 원본 불변", () => {
    const empty = core.emptyState(data);
    const one = core.setLabel(empty, data, "q2", "c1", 2);
    expect(plain(one.labels)).toEqual({ q2: { c1: 2 } });
    expect(plain(empty.labels)).toEqual({});
    for (const [queryId, itemId, relevance] of [
      ["q2", "c4", 1],
      ["q2", "Q2", 1],
      ["qX", "c1", 1],
      ["q2", "c1", 3],
      ["q2", "c1", 1.5],
      ["q2", "c1", "1"],
      ["q2", "__proto__", 1],
    ] as const) {
      expect(core.setLabel(one, data, queryId, itemId, relevance)).toBe(one);
    }
    const two = core.setLabel(one, data, "q2", "c1", 0);
    expect(core.getLabel(two, "q2", "c1")).toBe(0);
    const cleared = core.clearLabel(two, data, "q2", "c1");
    expect(plain(cleared.labels)).toEqual({});
    expect(core.clearLabel(cleared, data, "q2", "c1")).toBe(cleared);
    expect(core.getLabel(cleared, "q2", "c1")).toBeNull();
  });

  it("isQueryComplete / progress / firstUnfinishedIndex(후보 0 쿼리 제외)", () => {
    let state = core.emptyState(data);
    expect(plain(core.progress(state, data))).toEqual({ completedQueries: 0, totalQueries: 2, labeledCandidates: 0, totalCandidates: 5 });
    expect(core.firstUnfinishedIndex(state, data)).toBe(0);
    expect(core.isQueryComplete(state, data.queries[2] ?? data.queries[0]!)).toBe(false);
    state = labelAll(state, 0, 1);
    expect(core.isQueryComplete(state, data.queries[0]!)).toBe(true);
    expect(core.labeledCount(state, data.queries[0]!)).toBe(3);
    state = core.setLabel(state, data, "q1", "c4", 2);
    expect(plain(core.progress(state, data))).toEqual({ completedQueries: 1, totalQueries: 2, labeledCandidates: 4, totalCandidates: 5 });
    expect(core.firstUnfinishedIndex(state, data)).toBe(1);
    state = core.setLabel(state, data, "q1", "c5", 0);
    expect(core.firstUnfinishedIndex(state, data)).toBe(-1);
  });

  it("buildLabelsExport: sp2-labels-v1, entries (queryId,itemId) 정렬, labeler trim, labelsFileSchema 통과", () => {
    let state = labelAll(core.emptyState(data), 0, 2);
    state = core.setLabel(state, data, "q1", "c5", 0);
    state = { ...state, labeler: "  owner " };
    const exported = plain(core.buildLabelsExport(state, data, "2026-12-17T00:00:00.000Z"));
    expect(exported).toEqual({
      schemaVersion: "sp2-labels-v1",
      evalSetVersion: "sp2-test v/1",
      labeler: "owner",
      exportedAt: "2026-12-17T00:00:00.000Z",
      entries: [
        { queryId: "q1", itemId: "c5", relevance: 0 },
        { queryId: "q2", itemId: "c1", relevance: 2 },
        { queryId: "q2", itemId: "c2", relevance: 2 },
        { queryId: "q2", itemId: "c3", relevance: 2 },
      ],
    });
    expect(labelsFileSchema.parse(exported)).toEqual(exported);
  });

  it("parseLabelsImport: 왕복, 버전·스키마 불일치 거부, 풀 밖·잘못된 값·중복은 버리고 센다", () => {
    let state = labelAll(core.emptyState(data), 0, 1);
    state = { ...state, labeler: "owner" };
    const text = JSON.stringify(core.buildLabelsExport(state, data, "2026-12-17T00:00:00.000Z"));
    const back = core.parseLabelsImport(text, data);
    expect(back.ok).toBe(true);
    expect(back.droppedEntries).toBe(0);
    expect(plain(back.state)).toEqual({ labeler: "owner", labels: { q2: { c1: 1, c2: 1, c3: 1 } }, currentQueryId: "q2" });

    expect(core.parseLabelsImport("{bad", data)).toMatchObject({ ok: false });
    expect(core.parseLabelsImport("[]", data)).toMatchObject({ ok: false });
    const base = { schemaVersion: "sp2-labels-v1", evalSetVersion: "sp2-test v/1", labeler: "o", exportedAt: "x", entries: [] };
    expect(core.parseLabelsImport(JSON.stringify({ ...base, schemaVersion: "sp2-labels-v2" }), data)).toMatchObject({ ok: false });
    expect(core.parseLabelsImport(JSON.stringify({ ...base, evalSetVersion: "other" }), data)).toMatchObject({ ok: false });
    expect(core.parseLabelsImport(JSON.stringify({ ...base, entries: null }), data)).toMatchObject({ ok: false });
    const messy = core.parseLabelsImport(
      JSON.stringify({
        ...base,
        entries: [
          { queryId: "q2", itemId: "c1", relevance: 2 },
          { queryId: "q2", itemId: "c1", relevance: 0 },
          { queryId: "q2", itemId: "c4", relevance: 1 },
          { queryId: "qX", itemId: "c1", relevance: 1 },
          { queryId: "q1", itemId: "c4", relevance: 5 },
          "junk",
        ],
      }),
      data,
    );
    expect(messy.ok).toBe(true);
    expect(messy.droppedEntries).toBe(5);
    expect(plain(messy.state?.labels)).toEqual({ q2: { c1: 2 } });
  });

  it("serializeAutosave/parseAutosave: 형식, 왕복, 버전 불일치 거부, 풀 밖 버림", () => {
    let state = core.setLabel(core.emptyState(data), data, "q1", "c4", 2);
    state = { ...state, labeler: "owner", currentQueryId: "q1" };
    const text = core.serializeAutosave(state, data);
    expect(JSON.parse(text)).toEqual({ v: 1, evalSetVersion: "sp2-test v/1", labeler: "owner", currentQueryId: "q1", labels: { q1: { c4: 2 } } });
    const back = core.parseAutosave(text, data);
    expect(back.ok).toBe(true);
    expect(plain(back.state)).toEqual(plain(state));
    expect(core.parseAutosave(text.replace('"v":1', '"v":2'), data).ok).toBe(false);
    expect(core.parseAutosave(JSON.stringify({ ...JSON.parse(text), evalSetVersion: "x" }), data).ok).toBe(false);
    expect(core.parseAutosave("nope", data).ok).toBe(false);
    const dirty = core.parseAutosave(
      JSON.stringify({ v: 1, evalSetVersion: "sp2-test v/1", labeler: 3, currentQueryId: "gone", labels: { q1: { c4: 1, zz: 2 }, qX: { a: 1 }, q2: 7 } }),
      data,
    );
    expect(dirty.ok).toBe(true);
    expect(dirty.droppedEntries).toBe(3);
    expect(plain(dirty.state)).toEqual({ labeler: "", labels: { q1: { c4: 1 } }, currentQueryId: "q2" });
  });

  it("storageKey / exportFileName", () => {
    expect(core.storageKey("sp2-draft-s1")).toBe("pocketq.sp2.labeling.v1:sp2-draft-s1");
    expect(core.exportFileName("sp2 draft/s1", "2026-12-17T01:02:03.456Z")).toBe("sp2-labels-sp2_draft_s1-2026-12-17T01-02-03-456Z.json");
  });
});

describe("SP-2.2 풀링 보강 연속성(코어)", () => {
  const oldData: LabelingPageData = data;
  const newData: LabelingPageData = {
    ...data,
    evalSetVersion: "sp2-test v/1.p1",
    acceptedPreviousVersions: ["sp2-test v/1"],
    queries: [
      { queryId: "q2", itemId: "Q2", candidateItemIds: ["c3", "c6", "c1", "c2"] },
      { queryId: "q1", itemId: "Q1", candidateItemIds: ["c5", "c7", "c4"] },
      { queryId: "q0", itemId: "Q0", candidateItemIds: [] },
    ],
  };

  it("isAcceptedVersion / autosaveSourceVersions(현재 → 이전 최신부터)", () => {
    expect(core.isAcceptedVersion(newData, "sp2-test v/1.p1")).toBe(true);
    expect(core.isAcceptedVersion(newData, "sp2-test v/1")).toBe(true);
    expect(core.isAcceptedVersion(newData, "other")).toBe(false);
    expect(core.isAcceptedVersion(newData, 1)).toBe(false);
    expect(core.isAcceptedVersion(oldData, "sp2-test v/1.p1")).toBe(false);
    expect(plain(core.autosaveSourceVersions(oldData))).toEqual(["sp2-test v/1"]);
    expect(plain(core.autosaveSourceVersions({ ...newData, acceptedPreviousVersions: ["a", "a.p1"] }))).toEqual(["sp2-test v/1.p1", "a.p1", "a"]);
  });

  it("이전 키 자동 저장 이관: 라벨 유지, 이전에 완료된 쿼리는 미완료로, firstUnfinishedIndex = 그 쿼리", () => {
    let state = labelAll(core.emptyState(oldData), 0, 2);
    state = { ...core.setLabel(state, oldData, "q1", "c4", 1), labeler: "owner", currentQueryId: "q1" };
    expect(core.isQueryComplete(state, oldData.queries[0]!)).toBe(true);
    const oldText = core.serializeAutosave(state, oldData);

    // 현재 버전 키로 읽으면(기본값) 버전이 달라 거부된다.
    expect(core.parseAutosave(oldText, newData).ok).toBe(false);
    const migrated = core.parseAutosave(oldText, newData, "sp2-test v/1");
    expect(migrated.ok).toBe(true);
    expect(migrated.fromVersion).toBe("sp2-test v/1");
    expect(migrated.droppedEntries).toBe(0);
    const next = migrated.state;
    if (next === undefined) throw new Error("state 없음");
    expect(plain(next)).toEqual({ labeler: "owner", labels: { q1: { c4: 1 }, q2: { c1: 2, c2: 2, c3: 2 } }, currentQueryId: "q1" });
    expect(core.isQueryComplete(next, newData.queries[0]!)).toBe(false);
    expect(core.labeledCount(next, newData.queries[0]!)).toBe(3);
    expect(plain(core.progress(next, newData))).toEqual({ completedQueries: 0, totalQueries: 2, labeledCandidates: 4, totalCandidates: 7 });
    expect(core.firstUnfinishedIndex(next, newData)).toBe(0);
    // 새 키로 직렬화하면 현재 버전으로 저장된다.
    expect(JSON.parse(core.serializeAutosave(next, newData))).toMatchObject({ evalSetVersion: "sp2-test v/1.p1" });
    expect(core.parseAutosave(core.serializeAutosave(next, newData), newData).ok).toBe(true);
  });

  it("계보 밖 자동 저장·키와 내용 버전이 다른 자동 저장은 거부", () => {
    const outside = core.serializeAutosave(core.emptyState(oldData), { ...oldData, evalSetVersion: "sp2-test v/0" });
    expect(core.parseAutosave(outside, newData, "sp2-test v/0").ok).toBe(false);
    const oldText = core.serializeAutosave(core.emptyState(oldData), oldData);
    expect(core.parseAutosave(oldText, newData, "sp2-test v/0").ok).toBe(false);
    expect(core.parseAutosave(oldText, oldData).fromVersion).toBe("sp2-test v/1");
  });

  it("parseLabelsImport: 이전 버전 파일 수용(fromVersion), 계보 밖 버전 거부", () => {
    const state = { ...labelAll(core.emptyState(oldData), 0, 1), labeler: "owner" };
    const oldFile = JSON.stringify(core.buildLabelsExport(state, oldData, "2026-12-17T00:00:00.000Z"));
    const accepted = core.parseLabelsImport(oldFile, newData);
    expect(accepted.ok).toBe(true);
    expect(accepted.fromVersion).toBe("sp2-test v/1");
    expect(accepted.droppedEntries).toBe(0);
    expect(core.isQueryComplete(accepted.state ?? core.emptyState(newData), newData.queries[0]!)).toBe(false);
    expect(core.parseLabelsImport(oldFile, oldData).fromVersion).toBe("sp2-test v/1");
    const outside = JSON.stringify({ ...JSON.parse(oldFile), evalSetVersion: "sp2-test v/0" });
    expect(core.parseLabelsImport(outside, newData)).toMatchObject({ ok: false });
  });
});
