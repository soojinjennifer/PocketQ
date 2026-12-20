/**
 * SP-2 검색 지표(쿼리 단위 순수 함수). 정의는 아래와 같으며 테스트의 손계산 fixture로 고정한다.
 *
 * 공통 규칙
 * - 라벨된 쿼리(labeler가 있고 라벨 ≥1개)만 채점한다. 미라벨 쿼리는 무시한다.
 * - 런 결과의 순위는 `ranked` 배열 순서이며 1부터 센다(score로 재정렬하지 않는다).
 * - 라벨이 없는 결과 문항(미라벨 후보)의 relevance는 0으로 본다.
 * - 결과가 k개보다 짧으면 빈자리는 relevance 0으로 본다(분모는 줄이지 않는다).
 * - 쿼리 자기 자신이 결과에 있으면 relevance 0으로 계산한다(제거하지 않고 경고만 한다).
 * - R2 = 그 쿼리에서 relevance 2로 라벨된 문항 집합.
 * - 런에 결과가 없는 라벨 쿼리는 ranked = [](빈 결과)로 채점한다.
 * - 지표 값이 null이면 그 쿼리는 해당 지표 평균에서 제외된다. 평균은 포함된 쿼리의 산술평균이며,
 *   쿼리별 값은 반올림하지 않고 집계 평균만 소수점 6자리로 반올림한다.
 *
 * 지표
 * - Recall@k = |R2 ∩ top-k| / |R2|. |R2| = 0이면 null(제외). 분모가 |R2|이므로 |R2| > k이면 최댓값이 1보다 작다.
 * - nDCG@k: gain = 2^rel − 1, discount = 1/log2(rank + 1).
 *   DCG@k = Σ_{j ≤ min(k, len)} (2^rel_j − 1) / log2(j + 1).
 *   IDCG@k = 그 쿼리의 라벨 전체 relevance를 내림차순 정렬한 상위 k개로 계산한 DCG. IDCG = 0이면 null(제외).
 * - RR@10(평균하면 MRR@10): top-10 안에서 첫 relevance-2 결과 순위의 역수, 없으면 0. |R2| = 0이면 null(제외).
 * - top1StandardMatch: 1위 문항이 쿼리와 2022 성취기준 코드를 하나 이상 공유하면 1, 아니면 0.
 *   결과가 비어 있으면 0(포함). 1위가 쿼리 자기 자신이면 0. 쿼리에 2022 코드가 없으면 null(제외).
 * - top1AreaMatch: top1StandardMatch와 같되 areaKey 기준.
 * - hitAt5Rel1: top-5 안에 relevance ≥ 1 결과가 있으면 1, 없으면 0. relevance ≥ 1 라벨이 없으면 null(제외).
 * - unjudgedAt5 / unjudgedAt10(SP-2.2, 낮을수록 좋음): 런이 실제로 돌려준 top-k 중 판정(라벨)이 없는 결과의 비율.
 *   대상 = ranked.slice(0, k), 분모 = min(k, 결과 수). 미판정 = 쿼리 자기 자신이 아니고 labels에 없는 결과.
 *   relevance 0/1/2 라벨은 모두 "판정됨"이며, 후보 풀 밖이라도 라벨이 있으면 판정됨이다. 자기 자신은 판정된 것으로 본다.
 *   다른 지표와 달리 결과가 k개보다 짧을 때 빈자리를 세지 않는다(분모를 줄인다). 결과가 0개(런에 쿼리가 없거나 빈 결과)면
 *   null(평균 제외). 이 값이 높으면 위 지표들이 "미라벨 = 0" 규칙 때문에 과소평가되고 있다는 뜻이다(풀링 편향).
 */

export const METRIC_KS = [5, 10] as const;
export const MRR_CUTOFF = 10;
export const HIT_CUTOFF = 5;

export interface QueryJudgments {
  /** 쿼리 문항 itemId(결과에 있으면 relevance 0). */
  queryItemId: string;
  /** 라벨 itemId → relevance(0/1/2). */
  labels: ReadonlyMap<string, number>;
}

/** 결과 문항의 relevance. 자기 자신 0, 미라벨 0. */
export function relevanceOf(itemId: string, judgments: QueryJudgments): number {
  if (itemId === judgments.queryItemId) return 0;
  return judgments.labels.get(itemId) ?? 0;
}

function rel2Count(judgments: QueryJudgments): number {
  let count = 0;
  for (const [itemId, relevance] of judgments.labels) {
    if (relevance === 2 && itemId !== judgments.queryItemId) count += 1;
  }
  return count;
}

export function recallAtK(ranked: readonly string[], judgments: QueryJudgments, k: number): number | null {
  const total = rel2Count(judgments);
  if (total === 0) return null;
  let hits = 0;
  for (const itemId of ranked.slice(0, k)) {
    if (relevanceOf(itemId, judgments) === 2) hits += 1;
  }
  return hits / total;
}

function gain(relevance: number): number {
  return 2 ** relevance - 1;
}

function discountedSum(relevances: readonly number[], k: number): number {
  let sum = 0;
  relevances.slice(0, k).forEach((relevance, index) => {
    sum += gain(relevance) / Math.log2(index + 2);
  });
  return sum;
}

export function ndcgAtK(ranked: readonly string[], judgments: QueryJudgments, k: number): number | null {
  const ideal = [...judgments.labels.entries()]
    .filter(([itemId]) => itemId !== judgments.queryItemId)
    .map(([, relevance]) => relevance)
    .sort((a, b) => b - a);
  const idcg = discountedSum(ideal, k);
  if (idcg === 0) return null;
  const dcg = discountedSum(
    ranked.map((itemId) => relevanceOf(itemId, judgments)),
    k,
  );
  return dcg / idcg;
}

export function reciprocalRankAtK(ranked: readonly string[], judgments: QueryJudgments, k: number = MRR_CUTOFF): number | null {
  if (rel2Count(judgments) === 0) return null;
  const index = ranked.slice(0, k).findIndex((itemId) => relevanceOf(itemId, judgments) === 2);
  return index === -1 ? 0 : 1 / (index + 1);
}

export function hitAtKRel1(ranked: readonly string[], judgments: QueryJudgments, k: number = HIT_CUTOFF): number | null {
  const hasRel1 = [...judgments.labels.entries()].some(
    ([itemId, relevance]) => relevance >= 1 && itemId !== judgments.queryItemId,
  );
  if (!hasRel1) return null;
  return ranked.slice(0, k).some((itemId) => relevanceOf(itemId, judgments) >= 1) ? 1 : 0;
}

/** 런이 돌려준 top-k 중 미판정 비율. 정의는 파일 상단 JSDoc 참조. */
export function unjudgedAtK(ranked: readonly string[], judgments: QueryJudgments, k: number): number | null {
  const top = ranked.slice(0, k);
  if (top.length === 0) return null;
  let unjudged = 0;
  for (const itemId of top) {
    if (itemId !== judgments.queryItemId && !judgments.labels.has(itemId)) unjudged += 1;
  }
  return unjudged / top.length;
}

/**
 * 1위 문항이 쿼리와 키(2022 코드 또는 areaKey)를 공유하는지. 쿼리 키가 없으면 null,
 * 결과가 비었거나 1위가 자기 자신이면 0.
 */
export function top1KeyMatch(
  queryKeys: readonly string[],
  top1: { itemId: string; keys: readonly string[] } | null,
  queryItemId: string,
): number | null {
  if (queryKeys.length === 0) return null;
  if (top1 === null || top1.itemId === queryItemId) return 0;
  const set = new Set(queryKeys);
  return top1.keys.some((key) => set.has(key)) ? 1 : 0;
}

/** 평균(소수점 6자리 반올림). 값이 없으면 null. */
export function roundedMean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  let sum = 0;
  for (const value of values) sum += value;
  return Math.round((sum / values.length) * 1e6) / 1e6;
}
