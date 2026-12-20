import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EVAL_FIXTURE_CORPUS, loadFixtureCorpus } from "../../../test-support/syntheticNormalizedItem";
import { generateEvalDraft } from "../evaluation/evalDraft";
import { evalSetSchema, type EvalSet } from "../evaluation/evalSetSchema";
import { LABELS_SCHEMA_VERSION, type LabelsFile } from "../evaluation/labelsFileSchema";
import { validateEvalSet } from "../evaluation/validateEvalSet";
import { parseLabelImportArgs, resolveLabelImportPaths, runLabelImport, type LabelImportCliOptions } from "./label-import";

const silent = (): void => undefined;
const corpus = loadFixtureCorpus();
const draft = generateEvalDraft(corpus, { seed: "s1", size: 6, poolSize: 10, excludeFlags: [], evalSetVersion: "sp2-draft-s1" }).evalSet;

/** 앞 completeCount개 쿼리는 후보 전부, 다음 1개는 후보 1개만 라벨한다. */
function makeLabels(evalSet: EvalSet, completeCount: number, relevanceFor: (index: number) => number): LabelsFile {
  const entries: LabelsFile["entries"] = [];
  evalSet.queries.forEach((query, queryIndex) => {
    const pool = query.candidates ?? [];
    if (queryIndex < completeCount) {
      pool.forEach((candidate, index) => entries.push({ queryId: query.queryId, itemId: candidate.itemId, relevance: relevanceFor(index) }));
    } else if (queryIndex === completeCount && pool[0] !== undefined) {
      entries.push({ queryId: query.queryId, itemId: pool[0].itemId, relevance: 2 });
    }
  });
  return { schemaVersion: LABELS_SCHEMA_VERSION, evalSetVersion: evalSet.evalSetVersion, labeler: "owner", exportedAt: "2026-12-17T00:00:00.000Z", entries };
}

describe("parseLabelImportArgs", () => {
  it("필수 인자 4개와 --overwrite", () => {
    const argv = ["--eval-set", "e", "--labels", "l", "--corpus", "c", "--out", "o"];
    expect(parseLabelImportArgs(["--", ...argv])).toEqual({
      ok: true,
      options: { evalSet: "e", labels: "l", corpus: "c", out: "o", overwrite: false },
    });
    expect(parseLabelImportArgs([...argv, "--overwrite"])).toMatchObject({ ok: true, options: { overwrite: true } });
    for (let i = 0; i < argv.length; i += 2) expect(parseLabelImportArgs([...argv.slice(0, i), ...argv.slice(i + 2)]).ok).toBe(false);
    expect(parseLabelImportArgs([...argv, "--seed", "x"]).ok).toBe(false);
    expect(parseLabelImportArgs([...argv, "extra"]).ok).toBe(false);
    expect(parseLabelImportArgs(["--eval-set", " ", "--labels", "l", "--corpus", "c", "--out", "o"]).ok).toBe(false);
    expect(resolveLabelImportPaths({ evalSet: "e", labels: "/l", corpus: "c", out: "o", overwrite: true }, "/w")).toEqual({
      evalSet: "/w/e",
      labels: "/l",
      corpus: "/w/c",
      out: "/w/o",
      overwrite: true,
    });
  });
});

describe("runLabelImport", () => {
  let tempRoot: string;
  let draftFile: string;
  let labelsPath: string;
  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), "sp21-import-cli-"));
    draftFile = path.join(tempRoot, "draft.json");
    labelsPath = path.join(tempRoot, "labels.json");
    writeFileSync(draftFile, `${JSON.stringify(draft, null, 2)}\n`);
    writeFileSync(labelsPath, JSON.stringify(makeLabels(draft, 2, (index) => index % 3)));
  });
  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });
  const options = (overrides: Partial<LabelImportCliOptions>): LabelImportCliOptions => ({
    evalSet: draftFile,
    labels: labelsPath,
    corpus: EVAL_FIXTURE_CORPUS,
    out: path.join(tempRoot, "out", "labeled.json"),
    overwrite: false,
    ...overrides,
  });

  it("완전 라벨 쿼리만 반영, 재실행 바이트 동일, 출력은 스키마·검증 통과, 로그에 텍스트 없음", () => {
    const texts: string[] = [];
    for (const name of ["a.json", "b.json"]) {
      const lines: string[] = [];
      const result = runLabelImport(options({ out: path.join(tempRoot, name) }), (m) => lines.push(m));
      expect(result.exitCode).toBe(0);
      expect(lines[0]).toMatch(/^source usage_mode=REFERENCE_ONLY/);
      expect(lines).toContain("imported=2 overwritten=0 unchanged=0 partial=1 untouched=3 conflict=0");
      expect(lines).toContain("extended=0 labelsEvalSetVersion=sp2-draft-s1 lineage=same");
      expect(lines.some((line) => line.includes("LABELS_FROM_PREVIOUS_VERSION"))).toBe(false);
      expect(lines.some((line) => /^relevance 0=\d+ 1=\d+ 2=\d+$/.test(line))).toBe(true);
      expect(lines.some((line) => line.startsWith(`[WARN] PARTIAL_SKIPPED ${draft.queries[2]?.queryId ?? "?"}`))).toBe(true);
      expect(lines.join("\n")).not.toContain("합성 문항");
      expect(lines.join("\n")).not.toContain("합성 정답");
      texts.push(readFileSync(path.join(tempRoot, name), "utf-8"));
    }
    expect(texts[1]).toBe(texts[0]);
    const output = evalSetSchema.parse(JSON.parse(texts[0] ?? ""));
    const report = validateEvalSet(output, corpus);
    expect(report.errors).toEqual([]);
    expect(report.counts.labeledQueries).toBe(2);
    expect(output.queries[0]?.labeledAt).toBe("2026-12-17");
    expect(output.queries[2]?.labels).toEqual([]);
  });

  it("저장소 안 data/aihub 밖 출력·깨진 링크·입력과 같은 출력은 1, 파일 없음", () => {
    const fakeRepo = path.join(tempRoot, "repo");
    mkdirSync(fakeRepo);
    expect(runLabelImport(options({ out: path.join(fakeRepo, "labeled.json") }), silent, { repoRoot: fakeRepo }).exitCode).toBe(1);
    expect(readdirSync(fakeRepo)).toEqual([]);
    expect(runLabelImport(options({ out: labelsPath }), silent).exitCode).toBe(1);
    expect(runLabelImport(options({ out: draftFile }), silent).exitCode).toBe(1);
    expect(runLabelImport(options({ labels: path.join(tempRoot, "missing.json") }), silent).exitCode).toBe(1);
    const inside = runLabelImport(options({ out: path.join(fakeRepo, "data", "aihub", "x", "labeled.json") }), silent, { repoRoot: fakeRepo });
    expect(inside.exitCode).toBe(0);
  });

  it("라벨 파일 JSON/스키마 오류는 2, 파일 없음", () => {
    writeFileSync(labelsPath, "{bad");
    expect(runLabelImport(options({}), silent).exitCode).toBe(2);
    writeFileSync(labelsPath, JSON.stringify({ ...makeLabels(draft, 1, () => 1), exportedAt: "2026-12-17" }));
    const lines: string[] = [];
    expect(runLabelImport(options({}), (m) => lines.push(m)).exitCode).toBe(2);
    expect(lines.some((line) => line.includes("--labels: SCHEMA_INVALID: exportedAt"))).toBe(true);
    expect(existsSync(path.join(tempRoot, "out"))).toBe(false);
  });

  it("가져오기 오류(버전 불일치·풀 밖·relevance)는 3, 파일 없음", () => {
    writeFileSync(labelsPath, JSON.stringify({ ...makeLabels(draft, 1, () => 1), evalSetVersion: "other" }));
    const lines: string[] = [];
    expect(runLabelImport(options({}), (m) => lines.push(m)).exitCode).toBe(3);
    expect(lines).toContain("[ERROR] EVAL_SET_VERSION_MISMATCH queryId=- itemId=-");
    const bad = makeLabels(draft, 1, () => 1);
    bad.entries.push({ queryId: draft.queries[0]?.queryId ?? "", itemId: "SYN_EVAL_NOPE", relevance: 1 });
    bad.entries.push({ queryId: draft.queries[1]?.queryId ?? "", itemId: draft.queries[1]?.candidates?.[0]?.itemId ?? "", relevance: 1.5 });
    writeFileSync(labelsPath, JSON.stringify(bad));
    const lines2: string[] = [];
    expect(runLabelImport(options({}), (m) => lines2.push(m)).exitCode).toBe(3);
    expect(lines2.some((line) => line.startsWith("[ERROR] ITEM_NOT_IN_POOL"))).toBe(true);
    expect(lines2.some((line) => line.startsWith("[ERROR] INVALID_RELEVANCE"))).toBe(true);
    expect(existsSync(path.join(tempRoot, "out"))).toBe(false);
  });

  it("평가셋 검증 오류(코퍼스에 없는 쿼리 문항)는 3, 파일 없음", () => {
    const broken: EvalSet = { ...draft, queries: [...draft.queries, { queryId: "q-missing", itemId: "SYN_EVAL_MISSING", labeler: null, labeledAt: null, labels: [] }] };
    writeFileSync(draftFile, JSON.stringify(broken));
    const lines: string[] = [];
    expect(runLabelImport(options({}), (m) => lines.push(m)).exitCode).toBe(3);
    expect(lines.some((line) => line.startsWith("[ERROR] UNKNOWN_QUERY_ITEM queryId=q-missing"))).toBe(true);
    expect(existsSync(path.join(tempRoot, "out"))).toBe(false);
  });

  it("conflict 유지 → --overwrite 교체 → 같은 파일 재가져오기 unchanged", () => {
    const first = path.join(tempRoot, "first.json");
    expect(runLabelImport(options({ out: first }), silent).exitCode).toBe(0);
    writeFileSync(labelsPath, JSON.stringify(makeLabels(draft, 2, () => 2)));
    const conflictOut = path.join(tempRoot, "conflict.json");
    const conflictLines: string[] = [];
    expect(runLabelImport(options({ evalSet: first, out: conflictOut }), (m) => conflictLines.push(m)).exitCode).toBe(0);
    expect(conflictLines).toContain("imported=0 overwritten=0 unchanged=0 partial=1 untouched=3 conflict=2");
    expect(readFileSync(conflictOut, "utf-8")).toBe(readFileSync(first, "utf-8"));
    const overwriteOut = path.join(tempRoot, "overwrite.json");
    const overwriteLines: string[] = [];
    expect(runLabelImport(options({ evalSet: first, out: overwriteOut, overwrite: true }), (m) => overwriteLines.push(m)).exitCode).toBe(0);
    expect(overwriteLines).toContain("imported=2 overwritten=2 unchanged=0 partial=1 untouched=3 conflict=0");
    const overwritten = evalSetSchema.parse(JSON.parse(readFileSync(overwriteOut, "utf-8")));
    expect(overwritten.queries[0]?.labels.every((label) => label.relevance === 2)).toBe(true);
    const againLines: string[] = [];
    expect(runLabelImport(options({ evalSet: overwriteOut, out: path.join(tempRoot, "again.json") }), (m) => againLines.push(m)).exitCode).toBe(0);
    expect(againLines).toContain("imported=0 overwritten=0 unchanged=2 partial=1 untouched=3 conflict=0");
  });
});
