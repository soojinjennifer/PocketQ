import { compareCodeUnits } from "../cli/normalizeAihubItems.core";
import { normalizedItemSchema, type NormalizedItem } from "../normalizedItemSchema";

/**
 * SP-1 정규화 JSONL(코퍼스) 파서. 줄 단위로 JSON 파싱 + normalizedItemSchema 검증을 하고,
 * 실패한 줄은 줄 번호와 사유(경로·코드만, 문항 텍스트 없음)로 보고한다.
 */
export interface CorpusLineError {
  /** 1부터 시작하는 줄 번호. */
  line: number;
  /** `JSON_PARSE_ERROR` | `SCHEMA_INVALID: <path> (<code>)` | `DUPLICATE_ITEM_ID` */
  reason: string;
}

export interface Corpus {
  /** itemId 코드 유닛 순으로 정렬된 문항. 중복 itemId는 첫 번째만 남는다. */
  items: NormalizedItem[];
  byId: Map<string, NormalizedItem>;
  errors: CorpusLineError[];
}

export function formatZodIssue(issue: { path: readonly PropertyKey[]; code: string }): string {
  const issuePath = issue.path.map((segment) => String(segment)).join(".");
  return `${issuePath === "" ? "(root)" : issuePath} (${issue.code})`;
}

export function parseNormalizedJsonl(text: string): Corpus {
  const errors: CorpusLineError[] = [];
  const byId = new Map<string, NormalizedItem>();
  const lines = text.split("\n");
  lines.forEach((rawLine, index) => {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line.trim() === "") {
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      errors.push({ line: index + 1, reason: "JSON_PARSE_ERROR" });
      return;
    }
    const result = normalizedItemSchema.safeParse(parsed);
    if (!result.success) {
      const issue = result.error.issues[0];
      errors.push({
        line: index + 1,
        reason: `SCHEMA_INVALID: ${issue === undefined ? "(root) (unknown)" : formatZodIssue(issue)}`,
      });
      return;
    }
    if (byId.has(result.data.itemId)) {
      errors.push({ line: index + 1, reason: "DUPLICATE_ITEM_ID" });
      return;
    }
    byId.set(result.data.itemId, result.data);
  });
  const items = [...byId.values()].sort((a, b) => compareCodeUnits(a.itemId, b.itemId));
  const sortedById = new Map(items.map((item) => [item.itemId, item] as const));
  return { items, byId: sortedById, errors };
}

/** 코퍼스의 parserVersion(문항이 없으면 null). normalizedItemSchema가 리터럴이라 모든 문항이 같다. */
export function corpusParserVersion(corpus: Corpus): string | null {
  return corpus.items[0]?.parserVersion ?? null;
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort(compareCodeUnits);
}

/** 2022 성취기준 코드(null 제외, 중복 제거, 코드 유닛 정렬). */
export function codes2022(item: NormalizedItem): string[] {
  return sortedUnique(item.standards2022.flatMap((standard) => (standard.code === null ? [] : [standard.code])));
}

/** 2022 성취기준 areaKey(null 제외, 중복 제거, 코드 유닛 정렬). */
export function areaKeys2022(item: NormalizedItem): string[] {
  return sortedUnique(item.standards2022.flatMap((standard) => (standard.areaKey === null ? [] : [standard.areaKey])));
}

/** 학년 키. SP-1 리포트의 학년 분포 키와 같은 형식(`중학교 1학년`, 없으면 UNKNOWN). */
export function gradeKey(item: NormalizedItem): string {
  return `${item.school ?? "UNKNOWN"} ${item.grade ?? "UNKNOWN"}`;
}

/** 학교급(`중학교`/`고등학교`, 없으면 UNKNOWN). */
export function schoolLevel(item: NormalizedItem): string {
  return item.school ?? "UNKNOWN";
}

export function sharesAny(a: readonly string[], b: readonly string[]): boolean {
  if (a.length === 0 || b.length === 0) return false;
  const set = new Set(a);
  return b.some((value) => set.has(value));
}
