import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deriveAreaKey } from "../infrastructure/similarProblem/achievementStandard";
import { normalizedItemSchema, type NormalizedItem } from "../infrastructure/similarProblem/normalizedItemSchema";
import { parseNormalizedJsonl, type Corpus } from "../infrastructure/similarProblem/evaluation/corpus";

/**
 * SP-2 테스트용 합성 정규화 문항/코퍼스 도구(빌드 제외 디렉터리). 실제 AI Hub 텍스트를 쓰지 않는다.
 */
export const EVAL_FIXTURE_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../infrastructure/similarProblem/__fixtures__/eval-synthetic",
);
export const EVAL_FIXTURE_CORPUS = path.join(EVAL_FIXTURE_DIR, "corpus.jsonl");
export const EVAL_FIXTURE_GOLD = path.join(EVAL_FIXTURE_DIR, "evalset.gold.json");
export const EVAL_FIXTURE_RUN = path.join(EVAL_FIXTURE_DIR, "run.handcomputed.json");
/** SP-2.1 적대 텍스트 합성 코퍼스(라벨링 HTML 이스케이프·Playwright QA용). */
export const LABELING_FIXTURE_CORPUS = path.resolve(EVAL_FIXTURE_DIR, "../labeling-synthetic/corpus.jsonl");

export interface SyntheticItemInput {
  itemId: string;
  codes?: string[];
  school?: string | null;
  grade?: string | null;
  problemType?: NormalizedItem["problemType"];
  difficulty?: NormalizedItem["difficulty"];
  problemText?: string | null;
  /** 기본값 "합성 정답". */
  answerText?: string;
  /** 기본값 "합성 해설". */
  solutionText?: string;
}

/** 스키마를 통과하는 최소 합성 문항. problemText가 null이면 MISSING_PROBLEM, 코드가 없으면 NO_2022_STANDARD. */
export function makeSyntheticItem(input: SyntheticItemInput): NormalizedItem {
  const codes = input.codes ?? [];
  const problemText = input.problemText === undefined ? `합성 문항 ${input.itemId}` : input.problemText;
  const flags: NormalizedItem["qualityFlags"] = [];
  if (problemText === null) flags.push("MISSING_PROBLEM");
  if (codes.length === 0) flags.push("NO_2022_STANDARD");
  return normalizedItemSchema.parse({
    itemId: input.itemId,
    sourceFile: `synthetic/${input.itemId}.json`,
    dataset: "AIHUB_71859",
    school: input.school === undefined ? "중학교" : input.school,
    grade: input.grade === undefined ? "1학년" : input.grade,
    semester: "1학기",
    subject: "수학",
    revisionYear: "2015",
    publisher: "합성출판사",
    difficulty: input.difficulty === undefined ? "중" : input.difficulty,
    problemType: input.problemType === undefined ? "주관식" : input.problemType,
    standards2015: [],
    standards2022: codes.map((code) => ({ code, text: "합성 성취기준", areaKey: deriveAreaKey(code) })),
    problemText,
    answerText: input.answerText ?? "합성 정답",
    wrongChoiceTexts: [],
    solutionText: input.solutionText ?? "합성 해설",
    contentSources: { problem: problemText === null ? "NONE" : "TEXT", answer: "TEXT", wrongChoice: "NONE", solution: "TEXT" },
    qualityFlags: flags,
    parserVersion: "sp1-v1",
  });
}

export function corpusFromItems(items: readonly NormalizedItem[]): Corpus {
  return parseNormalizedJsonl(items.map((item) => JSON.stringify(item)).join("\n"));
}

export function loadFixtureCorpus(): Corpus {
  return parseNormalizedJsonl(readFileSync(EVAL_FIXTURE_CORPUS, "utf-8"));
}

export function readFixtureJson(filePath: string): unknown {
  return JSON.parse(readFileSync(filePath, "utf-8"));
}
