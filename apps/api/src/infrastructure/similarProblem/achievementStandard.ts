import type { AchievementStandard } from "./normalizedItemSchema";

/**
 * 성취기준 문자열 파싱 (SP-1).
 *
 * 입력 예: "[10수학01-01] 다항식의 사칙연산을 할 수 있다." → { code: "10수학01-01", text: "...", areaKey: "10수학01" }
 * - 빈/공백 항목은 버린다(예: 2009 성취기준의 [" "]).
 * - 한 문자열에 코드가 여러 개 있으면 각각 별도 항목으로 나눈다.
 * - 대괄호 코드가 없으면 { code: null, text, areaKey: null }로 남긴다(추측하지 않음).
 * - areaKey는 아래 두 형식만 인식하고, 그 밖의 형식은 null(→ UNPARSEABLE_STANDARD_CODE 플래그).
 */
const STANDARD_SEGMENT_REGEX = /\[([^[\]]+)\]\s*([^[]*)/g;

/** 2022 개정 하이픈 3단 형식: 10공수1-01-01 → "10공수1-01" */
const P_HYPHEN = /^(\d{1,2})([가-힣]+\d)-(\d{2})-(\d{2})$/u;
/** 2015 개정(및 2022 일부) 형식: 9수01-02 → "9수01", 12수학Ⅰ03-02 → "12수학Ⅰ03" */
const P_CLASSIC = /^(\d{1,2})([가-힣]+[ⅠⅡⅢ]?)(\d{2})-(\d{2})$/u;

export function deriveAreaKey(code: string): string | null {
  const hyphen = P_HYPHEN.exec(code);
  if (hyphen) {
    return `${hyphen[1] ?? ""}${hyphen[2] ?? ""}-${hyphen[3] ?? ""}`;
  }
  const classic = P_CLASSIC.exec(code);
  if (classic) {
    return `${classic[1] ?? ""}${classic[2] ?? ""}${classic[3] ?? ""}`;
  }
  return null;
}

export function parseAchievementStandards(entries: readonly string[] | null | undefined): AchievementStandard[] {
  const result: AchievementStandard[] = [];
  for (const entry of entries ?? []) {
    const trimmed = entry.trim();
    if (trimmed === "") {
      continue;
    }
    const matches = [...trimmed.matchAll(STANDARD_SEGMENT_REGEX)];
    if (matches.length === 0) {
      result.push({ code: null, text: trimmed, areaKey: null });
      continue;
    }
    for (const match of matches) {
      const code = (match[1] ?? "").trim();
      const text = (match[2] ?? "").trim();
      if (code === "") {
        result.push({ code: null, text, areaKey: null });
        continue;
      }
      result.push({ code, text, areaKey: deriveAreaKey(code) });
    }
  }
  return result;
}

/** 비어 있지 않은 항목이 하나라도 있는지(2009 성취기준은 저장하지 않고 리포트 집계에만 쓴다). */
export function hasNonBlankEntry(entries: readonly string[] | null | undefined): boolean {
  return (entries ?? []).some((entry) => entry.trim() !== "");
}
