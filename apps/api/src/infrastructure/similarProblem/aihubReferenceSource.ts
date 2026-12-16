import { readFileSync } from "node:fs";
import { resolveRepoPath } from "../curriculum/loadCurriculumSource";
import { referenceSourceSchema, type ReferenceSourceInput } from "../curriculum/referenceSourceSchema";

/** AI Hub 71859 참고자료 매니페스트(저장소 루트 기준). Stage 1 `reference_sources`와 같은 shape. */
export const AIHUB_SOURCE_MANIFEST_PATH = "data/references/aihub-71859/source.json";

/** 매니페스트를 읽어 referenceSourceSchema로 검증한다. 실패하면 throw(CLI에서 처리). */
export function loadAihubReferenceSource(): ReferenceSourceInput {
  const raw: unknown = JSON.parse(readFileSync(resolveRepoPath(AIHUB_SOURCE_MANIFEST_PATH), "utf-8"));
  return referenceSourceSchema.parse(raw);
}
