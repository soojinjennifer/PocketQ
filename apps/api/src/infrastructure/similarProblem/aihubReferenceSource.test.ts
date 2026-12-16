import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { resolveRepoPath } from "../curriculum/loadCurriculumSource";
import { isKnownReferenceSourceType, referenceSourceSchema } from "../curriculum/referenceSourceSchema";
import { AIHUB_SOURCE_MANIFEST_PATH, loadAihubReferenceSource } from "./aihubReferenceSource";

describe("AI Hub 71859 참고자료 매니페스트", () => {
  it("referenceSourceSchema로 파싱되고 REFERENCE_ONLY/미검증 라이선스로 고정된다", () => {
    const raw: unknown = JSON.parse(readFileSync(resolveRepoPath(AIHUB_SOURCE_MANIFEST_PATH), "utf-8"));
    const source = referenceSourceSchema.parse(raw);
    expect(source.usageMode).toBe("REFERENCE_ONLY");
    expect(source.licenseVerified).toBe(false);
    expect(source.sourceType).toBe("public_dataset");
    expect(isKnownReferenceSourceType(source.sourceType)).toBe(true);
    expect(source.subject).toEqual(["MATH"]);
  });

  it("loadAihubReferenceSource가 같은 결과를 돌려준다", () => {
    expect(loadAihubReferenceSource().usageMode).toBe("REFERENCE_ONLY");
  });
});
