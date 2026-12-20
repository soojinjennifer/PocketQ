import { z } from "zod";
import { AIHUB_DATASET_ID, qualityFlagSchema } from "../normalizedItemSchema";

/**
 * SP-2 평가셋 스키마(`sp2-evalset-v1`).
 *
 * 관련도(relevance):
 * - 2 = 유사(similar): 쿼리와 같은 개념/기능(같은 성취기준, 보통 같은 풀이 아이디어)이고 숫자·맥락·표면 형태만 다름.
 * - 1 = 관련(related): 같은 단원/영역이지만 다른 기능(허용 가능한 대안).
 * - 0 = 유사하지 않음(명시적 음성, 오검색표에 사용).
 * relevance 값 범위({0,1,2} 정수)는 스키마가 아니라 검증기(INVALID_RELEVANCE)가 보고한다.
 *
 * 쿼리가 "라벨됨"이려면 labeler가 있고 라벨이 1개 이상이어야 한다(`isLabeledQuery`).
 */
export const EVAL_SET_SCHEMA_VERSION = "sp2-evalset-v1";
export const RELEVANCE_VALUES = [0, 1, 2] as const;
export type Relevance = (typeof RELEVANCE_VALUES)[number];

/**
 * 후보 선정 사유. `RETRIEVED_TOP_K`는 SP-2.2 `similar:eval-augment`(풀링)가 런의 top-k에서 추가한 후보다.
 * 기존 SP-2/SP-2.1 파일이 그대로 파싱되도록 값은 끝에만 추가한다(초안 생성기는 앞의 3종만 만든다).
 */
export const CANDIDATE_REASONS = ["SAME_STANDARD_CODE", "SAME_AREA_KEY", "CROSS_AREA_DISTRACTOR", "RETRIEVED_TOP_K"] as const;
export type CandidateReason = (typeof CANDIDATE_REASONS)[number];

/**
 * queryId/runId에 허용하는 문자. 실제 AI Hub itemId에 한글이 들어가므로(`q-` + itemId),
 * 유니코드 문자·숫자와 `_ . -`만 허용한다(공백·경로 구분자 금지).
 */
export const QUERY_ID_REGEX = /^[\p{L}\p{N}_.-]{1,80}$/u;
export const RUN_ID_REGEX = /^[A-Za-z0-9_.-]{1,80}$/;
/** `--eval-set-version` 인자 검사용(기존 파일의 evalSetVersion은 min(1)만 요구한다). */
export const EVAL_SET_VERSION_REGEX = /^[A-Za-z0-9_.-]{1,80}$/;
/** `YYYY-MM-DD` 또는 `YYYY-MM-DDTHH:MM[:SS[.fff]](Z|±HH:MM)`. */
export const LABELED_AT_REGEX = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?$/;

export const labelSchema = z.strictObject({
  itemId: z.string().min(1),
  relevance: z.number(),
});

export const candidateSchema = z.strictObject({
  itemId: z.string().min(1),
  reason: z.enum(CANDIDATE_REASONS),
});

export const querySchema = z.strictObject({
  queryId: z.string().regex(QUERY_ID_REGEX),
  itemId: z.string().min(1),
  split: z.enum(["dev", "test"]).optional(),
  notes: z.string().optional(),
  labeler: z.string().min(1).nullable(),
  labeledAt: z.string().regex(LABELED_AT_REGEX).nullable(),
  candidates: z.array(candidateSchema).optional(),
  labels: z.array(labelSchema),
});

/**
 * SP-2.2 풀링 보강 계보 한 건. `fromEvalSetVersion`은 보강 직전 평가셋의 버전이며,
 * 라벨링 페이지(localStorage 키)와 라벨 가져오기는 계보에 선언된 이전 버전만 추가로 받아들인다.
 */
export const augmentationSchema = z.strictObject({
  tool: z.literal("similar:eval-augment"),
  fromEvalSetVersion: z.string().min(1),
  depth: z.number().int().min(1),
  /** runId 순. candidatesAdded = 이 런이 기여한 새 후보 수(여러 런이 같은 후보를 내면 각 런에 센다). */
  runs: z
    .array(
      z.strictObject({
        runId: z.string().regex(RUN_ID_REGEX),
        corpusParserVersion: z.string().min(1),
        candidatesAdded: z.number().int().min(0),
      }),
    )
    .min(1),
  /** 런 합집합 기준 총 추가 후보 수. */
  candidatesAdded: z.number().int().min(0),
});

export const evalSetSchema = z.strictObject({
  schemaVersion: z.literal(EVAL_SET_SCHEMA_VERSION),
  evalSetVersion: z.string().min(1),
  dataset: z.literal(AIHUB_DATASET_ID),
  corpusParserVersion: z.string().min(1),
  generator: z
    .strictObject({
      tool: z.literal("similar:eval-draft"),
      seed: z.string(),
      size: z.number().int(),
      poolSize: z.number().int(),
      excludeFlags: z.array(qualityFlagSchema),
      allocation: z.literal("equal-grade-type"),
    })
    .nullable(),
  augmentations: z.array(augmentationSchema).optional(),
  queries: z.array(querySchema),
});

export type EvalLabel = z.infer<typeof labelSchema>;
export type EvalCandidate = z.infer<typeof candidateSchema>;
export type EvalQuery = z.infer<typeof querySchema>;
export type EvalSet = z.infer<typeof evalSetSchema>;
export type EvalSetAugmentation = z.infer<typeof augmentationSchema>;

/**
 * 이 평가셋이 계보(`augmentations[].fromEvalSetVersion`)로 선언한 이전 버전(오래된 것부터, 중복 제거).
 * 현재 버전은 포함하지 않는다.
 */
export function acceptedPreviousEvalSetVersions(evalSet: Pick<EvalSet, "evalSetVersion" | "augmentations">): string[] {
  const result: string[] = [];
  for (const augmentation of evalSet.augmentations ?? []) {
    const version = augmentation.fromEvalSetVersion;
    if (version !== evalSet.evalSetVersion && !result.includes(version)) result.push(version);
  }
  return result;
}

/** 라벨됨 = labeler가 있고 라벨이 1개 이상. 라벨이 있어도 labeler가 null이면 미라벨(검증기가 경고). */
export function isLabeledQuery(query: Pick<EvalQuery, "labeler" | "labels">): boolean {
  return query.labeler !== null && query.labels.length >= 1;
}

export function isValidRelevance(value: number): value is Relevance {
  return Number.isInteger(value) && value >= 0 && value <= 2;
}
