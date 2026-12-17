import { z } from "zod";
import { QUERY_ID_REGEX } from "./evalSetSchema";

/**
 * SP-2.1 라벨 파일 스키마(`sp2-labels-v1`). 브라우저 라벨링 페이지가 내보내고 `similar:label-import`가 읽는다.
 *
 * - `exportedAt`: 페이지가 `Date.prototype.toISOString()`으로 쓴 UTC 시각(`Z` 형식, 소수초 허용, 오프셋 금지).
 * - `relevance`: 숫자이기만 하면 스키마는 통과하고, {0,1,2} 정수 여부는 가져오기 단계(INVALID_RELEVANCE)가 보고한다.
 */
export const LABELS_SCHEMA_VERSION = "sp2-labels-v1";

export const labelsEntrySchema = z.strictObject({
  queryId: z.string().regex(QUERY_ID_REGEX),
  itemId: z.string().min(1),
  relevance: z.number(),
});

export const labelsFileSchema = z.strictObject({
  schemaVersion: z.literal(LABELS_SCHEMA_VERSION),
  evalSetVersion: z.string().min(1),
  labeler: z.string().trim().min(1).max(100),
  exportedAt: z.iso.datetime(),
  entries: z.array(labelsEntrySchema),
});

export type LabelsEntry = z.infer<typeof labelsEntrySchema>;
export type LabelsFile = z.infer<typeof labelsFileSchema>;
