import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LABELING_FIXTURE_CORPUS, loadFixtureCorpus } from "../../../test-support/syntheticNormalizedItem";
import { generateEvalDraft } from "../evaluation/evalDraft";
import type { EvalSet } from "../evaluation/evalSetSchema";
import { parseNormalizedJsonl } from "../evaluation/corpus";
import { parseLabelHtmlArgs, resolveLabelHtmlPaths, runLabelHtml, type LabelHtmlCliOptions } from "./label-html";

const silent = (): void => undefined;
const corpus = parseNormalizedJsonl(readFileSync(LABELING_FIXTURE_CORPUS, "utf-8"));
const draft = generateEvalDraft(corpus, { seed: "qa1", size: 3, poolSize: 4, excludeFlags: [], evalSetVersion: "sp2-draft-qa1" }).evalSet;

function dataBlock(html: string): { queries: { candidateItemIds: string[] }[] } {
  const match = /<script type="application\/json" id="labeling-data">([\s\S]*?)<\/script>/.exec(html);
  return JSON.parse(match?.[1] ?? "null") as { queries: { candidateItemIds: string[] }[] };
}

describe("parseLabelHtmlArgs", () => {
  it("필수 3개 + 선택 --seed", () => {
    const argv = ["--eval-set", "e", "--corpus", "c", "--out", "o"];
    expect(parseLabelHtmlArgs(["--", ...argv])).toEqual({ ok: true, options: { evalSet: "e", corpus: "c", out: "o", seed: null } });
    expect(parseLabelHtmlArgs([...argv, "--seed", "s_1"])).toMatchObject({ ok: true, options: { seed: "s_1" } });
    expect(parseLabelHtmlArgs([...argv, "--seed", "bad seed"]).ok).toBe(false);
    expect(parseLabelHtmlArgs([...argv, "--seed", ""]).ok).toBe(false);
    for (let i = 0; i < argv.length; i += 2) expect(parseLabelHtmlArgs([...argv.slice(0, i), ...argv.slice(i + 2)]).ok).toBe(false);
    expect(parseLabelHtmlArgs([...argv, "--overwrite"]).ok).toBe(false);
    expect(parseLabelHtmlArgs([...argv, "extra"]).ok).toBe(false);
    expect(resolveLabelHtmlPaths({ evalSet: "e", corpus: "/c", out: "o", seed: null }, "/w")).toEqual({
      evalSet: "/w/e",
      corpus: "/c",
      out: "/w/o",
      seed: null,
    });
  });
});

describe("runLabelHtml", () => {
  let tempRoot: string;
  let draftFile: string;
  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), "sp21-html-cli-"));
    draftFile = path.join(tempRoot, "draft.json");
    writeFileSync(draftFile, `${JSON.stringify(draft, null, 2)}\n`);
  });
  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });
  const options = (overrides: Partial<LabelHtmlCliOptions>): LabelHtmlCliOptions => ({
    evalSet: draftFile,
    corpus: LABELING_FIXTURE_CORPUS,
    out: path.join(tempRoot, "out", "labeling.html"),
    seed: null,
    ...overrides,
  });

  it("HTML 생성, 재실행 바이트 동일, 로그에 텍스트 없음, 초안 시드 사용", () => {
    const pages: string[] = [];
    for (const name of ["a.html", "b.html"]) {
      const lines: string[] = [];
      const result = runLabelHtml(options({ out: path.join(tempRoot, name) }), (m) => lines.push(m));
      expect(result.exitCode).toBe(0);
      expect(lines[0]).toMatch(/^source usage_mode=REFERENCE_ONLY/);
      expect(lines.some((line) => /^queries=3 candidates=\d+ items=\d+ emptyPoolQueries=0 bytes=\d+$/.test(line))).toBe(true);
      expect(lines).toContain("evalSetVersion=sp2-draft-qa1 acceptedPreviousVersions=-");
      expect(lines.join("\n")).not.toMatch(/합성|<script|SEED_OVERRIDE/);
      pages.push(readFileSync(path.join(tempRoot, name), "utf-8"));
      expect(result.bytes).toBe(Buffer.byteLength(pages[pages.length - 1] ?? "", "utf-8"));
    }
    expect(pages[1]).toBe(pages[0]);
    expect(pages[0]?.startsWith("<!doctype html>")).toBe(true);
    const explicit = path.join(tempRoot, "explicit.html");
    expect(runLabelHtml(options({ out: explicit, seed: "qa1" }), silent).exitCode).toBe(0);
    expect(readFileSync(explicit, "utf-8")).toBe(pages[0]);
  });

  it("--seed가 초안 시드와 다르면 경고하고 순서가 달라진다", () => {
    const lines: string[] = [];
    const out = path.join(tempRoot, "override.html");
    expect(runLabelHtml(options({ out, seed: "other" }), (m) => lines.push(m)).exitCode).toBe(0);
    expect(lines.some((line) => line.startsWith("[WARN] SEED_OVERRIDE"))).toBe(true);
    const base = path.join(tempRoot, "base.html");
    expect(runLabelHtml(options({ out: base }), silent).exitCode).toBe(0);
    expect(dataBlock(readFileSync(out, "utf-8")).queries).not.toEqual(dataBlock(readFileSync(base, "utf-8")).queries);
  });

  it("generator가 null이면 --seed 필수(없으면 1), 있으면 0", () => {
    const noGenerator: EvalSet = { ...draft, generator: null };
    writeFileSync(draftFile, JSON.stringify(noGenerator));
    const lines: string[] = [];
    expect(runLabelHtml(options({}), (m) => lines.push(m)).exitCode).toBe(1);
    expect(lines.some((line) => line.startsWith("[ERROR] SEED_REQUIRED"))).toBe(true);
    expect(existsSync(path.join(tempRoot, "out"))).toBe(false);
    expect(runLabelHtml(options({ seed: "qa1" }), silent).exitCode).toBe(0);
  });

  it("경계: 저장소 안 data/aihub 밖·깨진 링크·입력과 같은 출력은 1, 파일 없음", () => {
    const fakeRepo = path.join(tempRoot, "repo");
    mkdirSync(fakeRepo);
    expect(runLabelHtml(options({ out: path.join(fakeRepo, "labeling.html") }), silent, { repoRoot: fakeRepo }).exitCode).toBe(1);
    expect(readdirSync(fakeRepo)).toEqual([]);
    const link = path.join(tempRoot, "link.html");
    symlinkSync(path.join(fakeRepo, "apps", "evil.html"), link);
    expect(runLabelHtml(options({ out: link }), silent, { repoRoot: fakeRepo }).exitCode).toBe(1);
    expect(readdirSync(fakeRepo)).toEqual([]);
    expect(runLabelHtml(options({ out: draftFile }), silent).exitCode).toBe(1);
    expect(runLabelHtml(options({ evalSet: path.join(tempRoot, "missing.json") }), silent).exitCode).toBe(1);
    const inside = runLabelHtml(options({ out: path.join(fakeRepo, "data", "aihub", "x", "labeling.html") }), silent, { repoRoot: fakeRepo });
    expect(inside.exitCode).toBe(0);
  });

  it("평가셋 스키마 오류 2, 검증 오류(다른 코퍼스) 3, 파일 없음", () => {
    writeFileSync(draftFile, '{"schemaVersion":"nope"}');
    expect(runLabelHtml(options({}), silent).exitCode).toBe(2);
    writeFileSync(draftFile, JSON.stringify(draft));
    const otherCorpus = path.join(tempRoot, "other.jsonl");
    writeFileSync(otherCorpus, `${loadFixtureCorpus().items.map((item) => JSON.stringify(item)).join("\n")}\n`);
    const lines: string[] = [];
    expect(runLabelHtml(options({ corpus: otherCorpus }), (m) => lines.push(m)).exitCode).toBe(3);
    expect(lines.some((line) => line.startsWith("[ERROR] UNKNOWN_QUERY_ITEM"))).toBe(true);
    expect(lines.join("\n")).not.toContain("합성");
    expect(existsSync(path.join(tempRoot, "out"))).toBe(false);
  });
});
