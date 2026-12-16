import type { AihubLabel } from "./aihubLabelSchema";
import { hasNonBlankEntry, parseAchievementStandards } from "./achievementStandard";
import {
  AIHUB_DATASET_ID,
  DIFFICULTIES,
  PARSER_VERSION,
  PROBLEM_TYPES,
  normalizedItemSchema,
  type ContentSource,
  type Difficulty,
  type NormalizedItem,
  type ProblemType,
} from "./normalizedItemSchema";
import { computeItemQualityFlags } from "./qualityFlags";

/**
 * AI Hub 라벨 1건 → 정규화 레코드 (SP-1).
 *
 * class_name은 같은 역할의 텍스트/이미지 변형이 섞여 있다(`정답(텍스트)`, `정답(이미지)` 등).
 * 두 변형 모두에서 역할별 내용을 문서 순서(learning_data_info 배열 순서 → class_info_list 순서)대로
 * 모은다 — class_num으로 정렬하지 않는다. 예전 파이썬 파서가 `정답(이미지)`만 읽어 정답이 누락되던
 * 결함을 막기 위한 규칙이다. 내용(LaTeX 포함)은 양끝 공백 제거 외에 바꾸지 않는다(NFC 정규화도 안 함).
 */
const CLASS_NAME_REGEX = /^\s*(문항|정답|오답|해설)\s*\(\s*(텍스트|이미지)\s*\)\s*$/u;

type Role = "problem" | "answer" | "wrongChoice" | "solution";
type Variant = "TEXT" | "IMAGE";

const ROLE_BY_LABEL: Record<string, Role> = {
  문항: "problem",
  정답: "answer",
  오답: "wrongChoice",
  해설: "solution",
};

interface Segment {
  text: string;
  variant: Variant;
}

export interface NormalizeItemStats {
  /** 인식하지 못한 class_name(NFC, 양끝 공백 제거) — 리포트 히스토그램용. */
  unknownClassNames: string[];
  /** 서로 다른 class_num 값의 개수. */
  classNumDistinctCount: number;
  /** 2009 성취기준에 비어 있지 않은 항목이 있는지(저장하지 않고 집계만). */
  hasNonBlank2009Standard: boolean;
}

export interface NormalizeItemResult {
  record: NormalizedItem;
  stats: NormalizeItemStats;
}

function toEnum<T extends string>(values: readonly T[], value: string | null): T | null {
  if (value === null) return null;
  const normalized = value.normalize("NFC");
  return values.find((candidate) => candidate === normalized) ?? null;
}

function contentSourceOf(segments: readonly Segment[]): ContentSource {
  const variants = new Set(segments.map((segment) => segment.variant));
  if (variants.size === 0) return "NONE";
  if (variants.size === 2) return "MIXED";
  return variants.has("TEXT") ? "TEXT" : "IMAGE";
}

function joinSegments(segments: readonly Segment[]): string | null {
  return segments.length === 0 ? null : segments.map((segment) => segment.text).join("\n");
}

export function normalizeAihubItem(label: AihubLabel, sourceFile: string): NormalizeItemResult {
  const segmentsByRole: Record<Role, Segment[]> = { problem: [], answer: [], wrongChoice: [], solution: [] };
  const unknownClassNames: string[] = [];
  const classNums = new Set<string>();

  for (const entry of label.learning_data_info) {
    classNums.add(entry.class_num === null || entry.class_num === undefined ? "null" : String(entry.class_num));
    const match = CLASS_NAME_REGEX.exec(entry.class_name.normalize("NFC"));
    const role = match ? ROLE_BY_LABEL[match[1] ?? ""] : undefined;
    if (!match || role === undefined) {
      unknownClassNames.push(entry.class_name.normalize("NFC").trim());
      continue;
    }
    const variant: Variant = match[2] === "텍스트" ? "TEXT" : "IMAGE";
    for (const info of entry.class_info_list) {
      const text = info.text_description?.trim() ?? "";
      if (text !== "") {
        segmentsByRole[role].push({ text, variant });
      }
    }
  }

  const raw = label.raw_data_info;
  const source = label.source_data_info;
  const difficulty: Difficulty | null = toEnum(DIFFICULTIES, source.level_of_difficulty);
  const problemType: ProblemType | null = toEnum(PROBLEM_TYPES, source.types_of_problems);
  const standards2015 = parseAchievementStandards(source["2015_achievement_standard"]);
  const standards2022 = parseAchievementStandards(source["2022_achievement_standard"]);
  const problemText = joinSegments(segmentsByRole.problem);
  const answerText = joinSegments(segmentsByRole.answer);
  const wrongChoiceTexts = segmentsByRole.wrongChoice.map((segment) => segment.text);
  const solutionText = joinSegments(segmentsByRole.solution);

  const qualityFlags = computeItemQualityFlags({
    problemText,
    answerText,
    wrongChoiceTexts,
    solutionText,
    difficulty,
    problemType,
    standards2015,
    standards2022,
    hasUnknownClassName: unknownClassNames.length > 0,
  });

  const record = normalizedItemSchema.parse({
    itemId: source.source_data_name,
    sourceFile,
    dataset: AIHUB_DATASET_ID,
    school: raw?.school ?? null,
    grade: raw?.grade ?? null,
    semester: raw?.semester ?? null,
    subject: raw?.subject ?? null,
    revisionYear: raw?.revision_year ?? null,
    publisher: raw?.publisher ?? null,
    difficulty,
    problemType,
    standards2015,
    standards2022,
    problemText,
    answerText,
    wrongChoiceTexts,
    solutionText,
    contentSources: {
      problem: contentSourceOf(segmentsByRole.problem),
      answer: contentSourceOf(segmentsByRole.answer),
      wrongChoice: contentSourceOf(segmentsByRole.wrongChoice),
      solution: contentSourceOf(segmentsByRole.solution),
    },
    qualityFlags,
    parserVersion: PARSER_VERSION,
  });

  return {
    record,
    stats: {
      unknownClassNames,
      classNumDistinctCount: classNums.size,
      hasNonBlank2009Standard: hasNonBlankEntry(source["2009_achievement_standard"]),
    },
  };
}
