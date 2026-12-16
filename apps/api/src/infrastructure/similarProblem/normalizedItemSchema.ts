import path from "node:path";
import { z } from "zod";

/**
 * SP-1 정규화 레코드 스키마. 정규화 결과는 항상 이 스키마로 한 번 더 파싱해서 내보낸다.
 *
 * 저장하지 않는 것(의도적): bbox 좌표(Type_value), raw_data_name, date, publication_year,
 * 2009 성취기준(리포트 집계만). 검색용이 아닌 정보는 SP-1 산출물에 남기지 않는다.
 */
export const PARSER_VERSION = "sp1-v1";
export const AIHUB_DATASET_ID = "AIHUB_71859";

/** 품질 플래그(정렬 순서 = 이 배열 순서). 플래그는 데이터를 설명할 뿐 문항을 제외하지 않는다. */
export const QUALITY_FLAGS = [
  "MISSING_PROBLEM",
  "MISSING_ANSWER",
  "MISSING_SOLUTION",
  "SHORT_STEM",
  "CHOICES_REFERENCED_BUT_ABSENT",
  "PLACEHOLDER_IN_TEXT",
  "UNBALANCED_LATEX",
  "NO_2022_STANDARD",
  "UNPARSEABLE_STANDARD_CODE",
  "INVALID_METADATA",
  "UNKNOWN_CLASS_NAME",
  "DUPLICATE_ITEM_ID",
  "ITEM_ID_FILENAME_MISMATCH",
] as const;
export type QualityFlag = (typeof QUALITY_FLAGS)[number];
export const qualityFlagSchema = z.enum(QUALITY_FLAGS);

/** 중복 제거 + QUALITY_FLAGS 순서로 정렬. */
export function sortQualityFlags(flags: Iterable<QualityFlag>): QualityFlag[] {
  const set = new Set(flags);
  return QUALITY_FLAGS.filter((flag) => set.has(flag));
}

export const DIFFICULTIES = ["상", "중", "하"] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];
export const PROBLEM_TYPES = ["주관식", "객관식"] as const;
export type ProblemType = (typeof PROBLEM_TYPES)[number];

/** 각 역할(문항/정답/오답/해설)의 내용이 어떤 변형(텍스트/이미지)에서 왔는지. */
export const CONTENT_SOURCES = ["NONE", "TEXT", "IMAGE", "MIXED"] as const;
export type ContentSource = (typeof CONTENT_SOURCES)[number];
export const contentSourceSchema = z.enum(CONTENT_SOURCES);

export const achievementStandardSchema = z.strictObject({
  code: z.string().min(1).nullable(),
  text: z.string(),
  areaKey: z.string().min(1).nullable(),
});
export type AchievementStandard = z.infer<typeof achievementStandardSchema>;

function isSafeRelativePosixPath(value: string): boolean {
  return (
    value.length > 0 &&
    !path.posix.isAbsolute(value) &&
    !/^[A-Za-z]:/.test(value) &&
    !value.includes("\\") &&
    !value.split("/").includes("..") &&
    value === value.normalize("NFC")
  );
}

const nullableText = z.string().min(1).nullable();

export const normalizedItemSchema = z
  .strictObject({
    itemId: z.string().min(1),
    sourceFile: z.string().refine(isSafeRelativePosixPath, {
      message: "sourceFile은 입력 디렉터리 기준 NFC 상대 POSIX 경로여야 합니다.",
    }),
    dataset: z.literal(AIHUB_DATASET_ID),
    school: nullableText,
    grade: nullableText,
    semester: nullableText,
    subject: nullableText,
    revisionYear: nullableText,
    publisher: nullableText,
    difficulty: z.enum(DIFFICULTIES).nullable(),
    problemType: z.enum(PROBLEM_TYPES).nullable(),
    standards2015: z.array(achievementStandardSchema),
    standards2022: z.array(achievementStandardSchema),
    problemText: nullableText,
    answerText: nullableText,
    wrongChoiceTexts: z.array(z.string().min(1)),
    solutionText: nullableText,
    contentSources: z.strictObject({
      problem: contentSourceSchema,
      answer: contentSourceSchema,
      wrongChoice: contentSourceSchema,
      solution: contentSourceSchema,
    }),
    qualityFlags: z.array(qualityFlagSchema).refine(
      (flags) => {
        const sorted = sortQualityFlags(flags);
        return sorted.length === flags.length && sorted.every((flag, index) => flag === flags[index]);
      },
      { message: "qualityFlags는 중복 없이 QUALITY_FLAGS 순서로 정렬되어야 합니다." },
    ),
    parserVersion: z.literal(PARSER_VERSION),
  })
  .refine((item) => (item.problemText === null) === item.qualityFlags.includes("MISSING_PROBLEM"), {
    message: "problemText가 null인 것과 MISSING_PROBLEM 플래그는 일치해야 합니다.",
    path: ["qualityFlags"],
  })
  .refine((item) => (item.answerText === null) === item.qualityFlags.includes("MISSING_ANSWER"), {
    message: "answerText가 null인 것과 MISSING_ANSWER 플래그는 일치해야 합니다.",
    path: ["qualityFlags"],
  })
  .refine((item) => (item.solutionText === null) === item.qualityFlags.includes("MISSING_SOLUTION"), {
    message: "solutionText가 null인 것과 MISSING_SOLUTION 플래그는 일치해야 합니다.",
    path: ["qualityFlags"],
  });
export type NormalizedItem = z.infer<typeof normalizedItemSchema>;
