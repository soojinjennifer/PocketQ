import { compareCodeUnits } from "../../cli/normalizeAihubItems.core";
import type { NormalizedItem } from "../../normalizedItemSchema";
import { areaKeys2022, codes2022, corpusParserVersion, gradeKey, sharesAny, type Corpus } from "../corpus";
import type { EvalSet } from "../evalSetSchema";
import { fnv1a32 } from "../prng";
import { RUN_FORMAT_VERSION, type RunFile, type RunResult } from "../runFileSchema";

/**
 * 베이스라인 `standard-match` (AI 없음).
 *
 * - tier 2: 쿼리와 2022 성취기준 코드를 하나 이상 공유.
 * - tier 1: 코드는 공유하지 않고 2022 areaKey만 공유.
 * - 그 밖의 문항은 반환하지 않는다. score = tier. 쿼리 자기 자신은 항상 제외한다.
 * - 정렬(tie-break): tier 내림차순 → 같은 학년(gradeKey) 우선 → 같은 유형 우선 → 같은 난이도 우선
 *   → fnv1a32(쿼리 itemId + "\u0000" + 후보 itemId) 오름차순 → itemId 코드 유닛 오름차순.
 */
export const STANDARD_MATCH_DEFAULT_RUN_ID = "standard-match-v1";

interface Scored {
  item: NormalizedItem;
  tier: number;
  sameGrade: number;
  sameType: number;
  sameDifficulty: number;
  hash: number;
}

export function rankStandardMatch(query: NormalizedItem, corpus: Corpus, depth: number): RunResult["ranked"] {
  const queryCodes = codes2022(query);
  const queryAreas = areaKeys2022(query);
  const queryGrade = gradeKey(query);
  const scored: Scored[] = [];
  for (const item of corpus.items) {
    if (item.itemId === query.itemId) continue;
    const tier = sharesAny(queryCodes, codes2022(item)) ? 2 : sharesAny(queryAreas, areaKeys2022(item)) ? 1 : 0;
    if (tier === 0) continue;
    scored.push({
      item,
      tier,
      sameGrade: gradeKey(item) === queryGrade ? 1 : 0,
      sameType: query.problemType !== null && item.problemType === query.problemType ? 1 : 0,
      sameDifficulty: query.difficulty !== null && item.difficulty === query.difficulty ? 1 : 0,
      hash: fnv1a32(`${query.itemId}\u0000${item.itemId}`),
    });
  }
  scored.sort(
    (a, b) =>
      b.tier - a.tier ||
      b.sameGrade - a.sameGrade ||
      b.sameType - a.sameType ||
      b.sameDifficulty - a.sameDifficulty ||
      a.hash - b.hash ||
      compareCodeUnits(a.item.itemId, b.item.itemId),
  );
  return scored.slice(0, depth).map((entry) => ({ itemId: entry.item.itemId, score: entry.tier }));
}

export interface BaselineOptions {
  depth: number;
  runId?: string;
}

export function sortedQueries(evalSet: EvalSet): EvalSet["queries"] {
  return [...evalSet.queries].sort((a, b) => compareCodeUnits(a.queryId, b.queryId));
}

export function requireQueryItem(corpus: Corpus, itemId: string): NormalizedItem {
  const item = corpus.byId.get(itemId);
  if (item === undefined) {
    throw new Error(`코퍼스에 없는 쿼리 itemId: ${itemId} (베이스라인 실행 전에 평가셋을 검증해야 합니다)`);
  }
  return item;
}

/** 평가셋의 모든 쿼리(미라벨 포함)를 queryId 순으로 검색해 런 파일을 만든다. */
export function runStandardMatch(evalSet: EvalSet, corpus: Corpus, options: BaselineOptions): RunFile {
  return {
    runFormatVersion: RUN_FORMAT_VERSION,
    runId: options.runId ?? STANDARD_MATCH_DEFAULT_RUN_ID,
    description: "standard-match baseline: tier 2 = shared 2022 code, tier 1 = shared areaKey only",
    corpusParserVersion: corpusParserVersion(corpus) ?? evalSet.corpusParserVersion,
    params: { method: "standard-match", depth: options.depth, restrictArea: false },
    results: sortedQueries(evalSet).map((query) => ({
      queryId: query.queryId,
      ranked: rankStandardMatch(requireQueryItem(corpus, query.itemId), corpus, options.depth),
    })),
  };
}
