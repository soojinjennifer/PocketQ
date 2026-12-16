import { z } from "zod";

/**
 * AI Hub "수학 교과 문제 풀이과정 데이터"(dataSetSn=71859) 라벨 JSON 입력 스키마 (SP-1).
 *
 * 구조(source_data_info.source_data_name, learning_data_info 배열, 각 항목의 class_name/
 * class_info_list)는 엄격하게 검증하고, 메타데이터 스칼라 값은 관대하게 받는다 — 실제 데이터에서
 * 문자열/숫자가 섞이거나 빈 문자열이 들어오는 경우가 있어 문자열로 통일하고 빈 값은 null로 만든다.
 * 메타데이터 값의 유효성(난이도/문항유형 enum 등)은 여기서 실패시키지 않고 품질 플래그로 표면화한다.
 */

/** string|number|null|undefined → 양끝 공백 제거 문자열, 빈 값은 null. */
const metaScalarSchema = z
  .union([z.string(), z.number()])
  .nullish()
  .transform((value): string | null => {
    if (value === null || value === undefined) {
      return null;
    }
    const text = String(value).trim();
    return text === "" ? null : text;
  });

const standardListSchema = z.array(z.string()).nullish();

const classInfoSchema = z.object({
  // bbox 좌표 등은 SP-1에서 쓰지 않으므로 형태를 강제하지 않는다(정규화 결과에도 저장하지 않음).
  Type: z.unknown(),
  Type_value: z.unknown(),
  text_description: z.string().nullish(),
});

const learningDataEntrySchema = z.object({
  class_num: z.union([z.number(), z.string()]).nullish(),
  class_name: z.string(),
  class_info_list: z.array(classInfoSchema),
});

export const aihubLabelSchema = z.object({
  raw_data_info: z
    .object({
      publisher: metaScalarSchema,
      school: metaScalarSchema,
      grade: metaScalarSchema,
      semester: metaScalarSchema,
      subject: metaScalarSchema,
      revision_year: metaScalarSchema,
    })
    .nullish(),
  source_data_info: z.object({
    source_data_name: z.string().trim().min(1),
    "2009_achievement_standard": standardListSchema,
    "2015_achievement_standard": standardListSchema,
    "2022_achievement_standard": standardListSchema,
    level_of_difficulty: metaScalarSchema,
    types_of_problems: metaScalarSchema,
  }),
  learning_data_info: z.array(learningDataEntrySchema),
});
export type AihubLabel = z.infer<typeof aihubLabelSchema>;
export type AihubLearningDataEntry = z.infer<typeof learningDataEntrySchema>;

export type AihubLabelParseResult =
  | { ok: true; label: AihubLabel }
  | { ok: false; reason: string };

/**
 * 원본 텍스트를 라벨로 파싱한다. 실패 사유에는 문항 원문이 섞이지 않도록 고정 코드와
 * 스키마 경로(키/인덱스)만 담는다 — V8의 JSON.parse 오류 메시지는 원문 일부를 포함할 수 있어
 * 그대로 쓰지 않는다.
 */
export function parseAihubLabelText(rawText: string): AihubLabelParseResult {
  const text = rawText.startsWith("﻿") ? rawText.slice(1) : rawText;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: "INVALID_JSON" };
  }
  const result = aihubLabelSchema.safeParse(parsed);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.map(String).join(".") || "(root)"} (${issue.code})`)
      .sort();
    return { ok: false, reason: `SCHEMA_INVALID: ${details.join(", ")}` };
  }
  return { ok: true, label: result.data };
}
