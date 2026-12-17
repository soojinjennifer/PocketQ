import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EVAL_FIXTURE_CORPUS, makeSyntheticItem } from "../../../test-support/syntheticNormalizedItem";
import { evalSetSchema } from "../evaluation/evalSetSchema";
import { parseEvalDraftArgs, resolveEvalDraftPaths, runEvalDraft, type EvalDraftCliOptions } from "./eval-draft";

const silent = (): void => undefined;

describe("parseEvalDraftArgs", () => {
  it("기본값과 맨 앞 --", () => {
    expect(parseEvalDraftArgs(["--", "--corpus", "c.jsonl", "--out", "d.json", "--seed", "s1"])).toEqual({
      ok: true,
      options: {
        corpus: "c.jsonl",
        out: "d.json",
        sheet: null,
        seed: "s1",
        size: 100,
        poolSize: 30,
        excludeFlags: [],
        evalSetVersion: "sp2-draft-s1",
      },
    });
  });

  it("선택 인자", () => {
    const parsed = parseEvalDraftArgs([
      "--corpus", "c", "--out", "o", "--seed", "a_b-1", "--size", "5", "--pool-size", "3",
      "--exclude-flags", "SHORT_STEM, MISSING_PROBLEM,SHORT_STEM", "--sheet", "s.md", "--eval-set-version", "v9",
    ]);
    expect(parsed).toEqual({
      ok: true,
      options: {
        corpus: "c",
        out: "o",
        sheet: "s.md",
        seed: "a_b-1",
        size: 5,
        poolSize: 3,
        excludeFlags: ["SHORT_STEM", "MISSING_PROBLEM"],
        evalSetVersion: "v9",
      },
    });
  });

  it.each([
    [[]],
    [["--out", "o", "--seed", "s"]],
    [["--corpus", "c", "--seed", "s"]],
    [["--corpus", "c", "--out", "o"]],
    [["--corpus", "c", "--out", "o", "--seed", "bad seed"]],
    [["--corpus", "c", "--out", "o", "--seed", "s", "--size", "0"]],
    [["--corpus", "c", "--out", "o", "--seed", "s", "--size", "1001"]],
    [["--corpus", "c", "--out", "o", "--seed", "s", "--pool-size", "2"]],
    [["--corpus", "c", "--out", "o", "--seed", "s", "--pool-size", "201"]],
    [["--corpus", "c", "--out", "o", "--seed", "s", "--exclude-flags", "NOT_A_FLAG"]],
    [["--corpus", "c", "--out", "o", "--seed", "s", "--embed"]],
    [["--corpus", "c", "--out", "o", "--seed", "s", "extra"]],
  ])("잘못된 인자는 오류: %j", (argv) => {
    expect(parseEvalDraftArgs(argv).ok).toBe(false);
  });
});

describe("runEvalDraft", () => {
  let tempRoot: string;
  const options = (overrides: Partial<EvalDraftCliOptions>): EvalDraftCliOptions => ({
    corpus: EVAL_FIXTURE_CORPUS,
    out: path.join(tempRoot, "out", "draft.json"),
    sheet: null,
    seed: "s1",
    size: 6,
    poolSize: 10,
    excludeFlags: [],
    evalSetVersion: "sp2-draft-s1",
    ...overrides,
  });

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), "sp2-draft-cli-"));
  });
  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it("초안과 시트만 만들고, 재실행은 바이트 동일, 헤더/요약 출력", () => {
    const outputs: string[][] = [];
    for (const run of ["a", "b"]) {
      const lines: string[] = [];
      const out = path.join(tempRoot, run, "draft.json");
      const sheet = path.join(tempRoot, run, "sheet.md");
      expect(runEvalDraft(options({ out, sheet }), (m) => lines.push(m)).exitCode).toBe(0);
      expect(lines[0]).toMatch(/^source usage_mode=REFERENCE_ONLY, license=UNVERIFIED/);
      expect(lines.some((line) => line.startsWith("cell 중학교 1학년|객관식: available=4"))).toBe(true);
      expect(lines.join("\n")).not.toContain("합성 문항");
      expect(readdirSync(path.join(tempRoot, run)).sort()).toEqual(["draft.json", "sheet.md"]);
      outputs.push([readFileSync(out, "utf-8"), readFileSync(sheet, "utf-8")]);
    }
    expect(outputs[1]).toEqual(outputs[0]);
    const draftText = outputs[0]?.[0] ?? "";
    expect(draftText.endsWith("\n")).toBe(true);
    const draft = evalSetSchema.parse(JSON.parse(draftText));
    expect(draft.queries).toHaveLength(6);
    expect(draft.queries.every((query) => query.labels.length === 0 && query.labeler === null)).toBe(true);
  });

  it("저장소 안이지만 data/aihub 밖 출력은 종료 코드 1, 파일 없음", () => {
    const fakeRepo = path.join(tempRoot, "repo");
    mkdirSync(fakeRepo);
    const result = runEvalDraft(
      options({ out: path.join(fakeRepo, "draft.json"), sheet: path.join(fakeRepo, "data", "aihub", "s.md") }),
      silent,
      { repoRoot: fakeRepo },
    );
    expect(result.exitCode).toBe(1);
    expect(readdirSync(fakeRepo)).toEqual([]);
    const sheetOutside = runEvalDraft(
      options({ out: path.join(fakeRepo, "data", "aihub", "d.json"), sheet: path.join(fakeRepo, "s.md") }),
      silent,
      { repoRoot: fakeRepo },
    );
    expect(sheetOutside.exitCode).toBe(1);
    expect(readdirSync(fakeRepo)).toEqual([]);
    const inside = runEvalDraft(options({ out: path.join(fakeRepo, "data", "aihub", "x", "d.json") }), silent, { repoRoot: fakeRepo });
    expect(inside.exitCode).toBe(0);
  });

  it("코퍼스 없음 1, 코퍼스 줄 오류 2, 빈 코퍼스 3", () => {
    expect(runEvalDraft(options({ corpus: path.join(tempRoot, "missing.jsonl") }), silent).exitCode).toBe(1);
    const broken = path.join(tempRoot, "broken.jsonl");
    writeFileSync(broken, "{bad\n");
    expect(runEvalDraft(options({ corpus: broken }), silent).exitCode).toBe(2);
    const empty = path.join(tempRoot, "empty.jsonl");
    writeFileSync(empty, "\n");
    expect(runEvalDraft(options({ corpus: empty }), silent).exitCode).toBe(3);
    expect(readdirSync(tempRoot).sort()).toEqual(["broken.jsonl", "empty.jsonl"]);
  });

  it("출력이 입력과 같은 파일이면 종료 코드 1", () => {
    const corpusCopy = path.join(tempRoot, "c.jsonl");
    writeFileSync(corpusCopy, readFileSync(EVAL_FIXTURE_CORPUS, "utf-8"));
    expect(runEvalDraft(options({ corpus: corpusCopy, out: corpusCopy }), silent).exitCode).toBe(1);
  });

  it("LOW-1: --out이 깨진 심볼릭 링크면 종료 코드 1, 링크 대상 미생성", () => {
    const target = path.join(tempRoot, "target", "draft.json");
    const link = path.join(tempRoot, "draft-link.json");
    symlinkSync(target, link);
    expect(runEvalDraft(options({ out: link }), silent).exitCode).toBe(1);
    expect(existsSync(path.join(tempRoot, "target"))).toBe(false);
  });

  it("LOW-2: 출력이 evalSetSchema를 통과하지 못하면(queryId 형식) 종료 코드 3, 파일 없음", () => {
    const corpusFile = path.join(tempRoot, "bad-corpus.jsonl");
    const items = [
      makeSyntheticItem({ itemId: "SYN BAD 1", codes: ["9수01-01"] }),
      makeSyntheticItem({ itemId: "SYN_OK_2", codes: ["9수01-01"] }),
      makeSyntheticItem({ itemId: "SYN_OK_3", codes: ["9수01-02"] }),
      makeSyntheticItem({ itemId: "SYN_OK_4", codes: ["9수02-01"] }),
    ];
    writeFileSync(corpusFile, `${items.map((item) => JSON.stringify(item)).join("\n")}\n`);
    const lines: string[] = [];
    const out = path.join(tempRoot, "out", "draft.json");
    const sheet = path.join(tempRoot, "out", "sheet.md");
    const result = runEvalDraft(options({ corpus: corpusFile, out, sheet, size: 4, poolSize: 3 }), (m) => lines.push(m));
    expect(result.exitCode).toBe(3);
    expect(lines.some((line) => /OUTPUT_SCHEMA_INVALID: queries\.\d+\.queryId/.test(line))).toBe(true);
    expect(lines.join("\n")).not.toContain("합성 문항");
    expect(existsSync(path.join(tempRoot, "out"))).toBe(false);
  });

  it("resolveEvalDraftPaths는 상대경로를 기준 디렉터리로 해석", () => {
    const resolved = resolveEvalDraftPaths(options({ corpus: "c.jsonl", out: "o/d.json", sheet: "s.md" }), "/work");
    expect([resolved.corpus, resolved.out, resolved.sheet]).toEqual(["/work/c.jsonl", "/work/o/d.json", "/work/s.md"]);
  });
});
