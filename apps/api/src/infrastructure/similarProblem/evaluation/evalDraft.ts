import { compareCodeUnits } from "../cli/normalizeAihubItems.core";
import { AIHUB_DATASET_ID, QUALITY_FLAGS, sortQualityFlags, type NormalizedItem, type QualityFlag } from "../normalizedItemSchema";
import { areaKeys2022, codes2022, corpusParserVersion, gradeKey, schoolLevel, sharesAny, type Corpus } from "./corpus";
import { EVAL_SET_SCHEMA_VERSION, type CandidateReason, type EvalCandidate, type EvalSet } from "./evalSetSchema";
import { deriveSeed, mulberry32, seededShuffle } from "./prng";

/**
 * SP-2 평가셋 초안 생성기(AI 없음, 결정적). 라벨은 항상 비어 있고 labeler/labeledAt은 null이다.
 *
 * 쿼리 선택
 * - 적격 쿼리: `excludeFlags` 플래그가 하나라도 있는 문항과 problemText가 null인 문항을 뺀 나머지.
 *   excludeFlags는 쿼리 선택에만 적용된다(후보 풀은 전체 코퍼스).
 * - 층(칸) = `gradeKey|problemType`. 배분(`equal-grade-type`): 칸을 코드 유닛 순으로 정렬하고,
 *   활성 칸(가용 > 배정)이 m개일 때 base = floor(remaining / m), extra = remaining % m,
 *   앞 extra개 칸에 +1, 배정 = min(가용, 기존 + base + 보너스)를 remaining이 0이거나 활성 칸이 없을 때까지 반복.
 * - 칸 안 선택: itemId 정렬 후 시드 셔플(`deriveSeed(seed, "cell", cellKey)`).
 *   1패스(칸 순서대로): 첫 2022 코드가 아직 어떤 쿼리에도 쓰이지 않은 문항만, 2패스: 셔플 순서로 나머지 채움.
 * - queryId = "q-" + itemId, 쿼리는 itemId 순.
 *
 * 후보 풀(쿼리 자기 자신 제외, 시드 `deriveSeed(seed, "pool", queryId, tier)`)
 * - A = ceil(0.6P) `SAME_STANDARD_CODE`(2022 코드 공유)
 * - C = P ≥ 3이면 max(1, floor(0.1P)) `CROSS_AREA_DISTRACTOR`(areaKey 비공유 + 같은 학교급, 없으면 areaKey 비공유 전체)
 * - B = P − A − C `SAME_AREA_KEY`(areaKey 공유, 코드 비공유). A가 부족하면 부족분을 B로 넘긴다(C는 고정).
 * - A/B 순서: 같은 gradeKey 먼저, 그 안에서는 시드 셔플 순. 출력 candidates는 itemId 순.
 */
export const DEFAULT_DRAFT_SIZE = 100;
export const DEFAULT_POOL_SIZE = 30;

export interface DraftOptions {
  seed: string;
  size: number;
  poolSize: number;
  excludeFlags: readonly QualityFlag[];
  evalSetVersion: string;
}

export interface DraftCellSummary {
  cell: string;
  available: number;
  allocated: number;
}

export interface DraftSummary {
  corpusItems: number;
  eligible: number;
  /** 제외 사유별 문항 수(한 문항이 여러 사유에 동시에 셀 수 있음). */
  excludedByReason: Record<string, number>;
  excludedTotal: number;
  cells: DraftCellSummary[];
  selected: number;
  uniqueFirstCodes: number;
  uniqueCodes: number;
  /** 후보 풀 크기 → 쿼리 수(풀 크기 오름차순). */
  poolSizeDistribution: Record<string, number>;
  warnings: string[];
}

export interface DraftResult {
  evalSet: EvalSet;
  summary: DraftSummary;
}

export const MISSING_PROBLEM_TEXT_REASON = "PROBLEM_TEXT_NULL";

export function cellKey(item: NormalizedItem): string {
  return `${gradeKey(item)}|${item.problemType ?? "UNKNOWN"}`;
}

/** 칸별 가용 수 → 배정 수(`equal-grade-type`). 입력 순서와 무관하게 칸 키 코드 유닛 순으로 처리한다. */
export function allocateEqual(available: ReadonlyMap<string, number>, size: number): Map<string, number> {
  const cells = [...available.keys()].sort(compareCodeUnits);
  const allocation = new Map<string, number>(cells.map((cell) => [cell, 0]));
  let remaining = size;
  for (;;) {
    const active = cells.filter((cell) => (available.get(cell) ?? 0) > (allocation.get(cell) ?? 0));
    if (remaining <= 0 || active.length === 0) break;
    const base = Math.floor(remaining / active.length);
    const extra = remaining % active.length;
    active.forEach((cell, index) => {
      const current = allocation.get(cell) ?? 0;
      const next = Math.min(available.get(cell) ?? 0, current + base + (index < extra ? 1 : 0));
      remaining -= next - current;
      allocation.set(cell, next);
    });
  }
  return allocation;
}

export function poolTargets(poolSize: number): { a: number; b: number; c: number } {
  const a = Math.ceil(0.6 * poolSize);
  const c = poolSize >= 3 ? Math.max(1, Math.floor(0.1 * poolSize)) : 0;
  return { a, b: poolSize - a - c, c };
}

function sameGradeFirst(items: readonly NormalizedItem[], queryGrade: string): NormalizedItem[] {
  return [
    ...items.filter((item) => gradeKey(item) === queryGrade),
    ...items.filter((item) => gradeKey(item) !== queryGrade),
  ];
}

export function buildCandidatePool(
  query: NormalizedItem,
  queryId: string,
  corpus: Corpus,
  seed: string,
  poolSize: number,
): EvalCandidate[] {
  const queryCodes = codes2022(query);
  const queryAreas = areaKeys2022(query);
  const queryGrade = gradeKey(query);
  const querySchool = schoolLevel(query);
  const tierA: NormalizedItem[] = [];
  const tierB: NormalizedItem[] = [];
  const crossArea: NormalizedItem[] = [];
  for (const item of corpus.items) {
    if (item.itemId === query.itemId) continue;
    if (sharesAny(queryCodes, codes2022(item))) tierA.push(item);
    else if (sharesAny(queryAreas, areaKeys2022(item))) tierB.push(item);
    else crossArea.push(item);
  }
  const sameSchool = crossArea.filter((item) => schoolLevel(item) === querySchool);
  const tierC = sameSchool.length > 0 ? sameSchool : crossArea;
  const shuffle = (items: readonly NormalizedItem[], tier: string): NormalizedItem[] =>
    seededShuffle(
      [...items].sort((a, b) => compareCodeUnits(a.itemId, b.itemId)),
      mulberry32(deriveSeed(seed, "pool", queryId, tier)),
    );

  const targets = poolTargets(poolSize);
  const pickedA = sameGradeFirst(shuffle(tierA, "A"), queryGrade).slice(0, targets.a);
  const bTarget = targets.b + (targets.a - pickedA.length);
  const pickedB = sameGradeFirst(shuffle(tierB, "B"), queryGrade).slice(0, bTarget);
  const pickedC = shuffle(tierC, "C").slice(0, targets.c);

  const withReason = (items: readonly NormalizedItem[], reason: CandidateReason): EvalCandidate[] =>
    items.map((item) => ({ itemId: item.itemId, reason }));
  return [
    ...withReason(pickedA, "SAME_STANDARD_CODE"),
    ...withReason(pickedB, "SAME_AREA_KEY"),
    ...withReason(pickedC, "CROSS_AREA_DISTRACTOR"),
  ].sort((a, b) => compareCodeUnits(a.itemId, b.itemId));
}

function sortedNumericRecord(counts: ReadonlyMap<number, number>): Record<string, number> {
  const result: Record<string, number> = {};
  for (const key of [...counts.keys()].sort((a, b) => a - b)) result[String(key)] = counts.get(key) ?? 0;
  return result;
}

export function generateEvalDraft(corpus: Corpus, options: DraftOptions): DraftResult {
  const excludeSet = new Set(options.excludeFlags);
  const excludedCounts = new Map<string, number>();
  for (const flag of QUALITY_FLAGS) if (excludeSet.has(flag)) excludedCounts.set(flag, 0);
  excludedCounts.set(MISSING_PROBLEM_TEXT_REASON, 0);

  const eligibleByCell = new Map<string, NormalizedItem[]>();
  let excludedTotal = 0;
  for (const item of corpus.items) {
    const hitFlags = item.qualityFlags.filter((flag) => excludeSet.has(flag));
    const missingText = item.problemText === null;
    for (const flag of hitFlags) excludedCounts.set(flag, (excludedCounts.get(flag) ?? 0) + 1);
    if (missingText) {
      excludedCounts.set(MISSING_PROBLEM_TEXT_REASON, (excludedCounts.get(MISSING_PROBLEM_TEXT_REASON) ?? 0) + 1);
    }
    if (hitFlags.length > 0 || missingText) {
      excludedTotal += 1;
      continue;
    }
    const key = cellKey(item);
    const list = eligibleByCell.get(key) ?? [];
    list.push(item);
    eligibleByCell.set(key, list);
  }

  const available = new Map([...eligibleByCell.entries()].map(([key, items]) => [key, items.length] as const));
  const eligible = [...available.values()].reduce((sum, value) => sum + value, 0);
  const allocation = allocateEqual(available, options.size);
  const cells = [...available.keys()].sort(compareCodeUnits);

  const shuffledByCell = new Map(
    cells.map((cell) => [
      cell,
      seededShuffle(
        [...(eligibleByCell.get(cell) ?? [])].sort((a, b) => compareCodeUnits(a.itemId, b.itemId)),
        mulberry32(deriveSeed(options.seed, "cell", cell)),
      ),
    ]),
  );
  const selectedIds = new Set<string>();
  const selected: NormalizedItem[] = [];
  const countByCell = new Map<string, number>(cells.map((cell) => [cell, 0]));
  const usedFirstCodes = new Set<string>();
  const take = (cell: string, item: NormalizedItem): void => {
    selectedIds.add(item.itemId);
    selected.push(item);
    countByCell.set(cell, (countByCell.get(cell) ?? 0) + 1);
  };
  // 1패스: 첫 2022 코드가 아직 쓰이지 않은 문항만(코드 다양성).
  for (const cell of cells) {
    const target = allocation.get(cell) ?? 0;
    for (const item of shuffledByCell.get(cell) ?? []) {
      if ((countByCell.get(cell) ?? 0) >= target) break;
      const firstCode = codes2022(item)[0];
      if (firstCode === undefined || usedFirstCodes.has(firstCode)) continue;
      usedFirstCodes.add(firstCode);
      take(cell, item);
    }
  }
  // 2패스: 셔플 순서로 남은 배정을 채운다.
  for (const cell of cells) {
    const target = allocation.get(cell) ?? 0;
    for (const item of shuffledByCell.get(cell) ?? []) {
      if ((countByCell.get(cell) ?? 0) >= target) break;
      if (selectedIds.has(item.itemId)) continue;
      take(cell, item);
    }
  }

  selected.sort((a, b) => compareCodeUnits(a.itemId, b.itemId));
  const poolSizes = new Map<number, number>();
  const allCodes = new Set<string>();
  const firstCodes = new Set<string>();
  const queries: EvalSet["queries"] = selected.map((item) => {
    const queryId = `q-${item.itemId}`;
    const candidates = buildCandidatePool(item, queryId, corpus, options.seed, options.poolSize);
    poolSizes.set(candidates.length, (poolSizes.get(candidates.length) ?? 0) + 1);
    const codes = codes2022(item);
    for (const code of codes) allCodes.add(code);
    if (codes[0] !== undefined) firstCodes.add(codes[0]);
    return { queryId, itemId: item.itemId, labeler: null, labeledAt: null, candidates, labels: [] };
  });

  const warnings: string[] = [];
  if (options.size > eligible) warnings.push("SIZE_EXCEEDS_ELIGIBLE");

  const excludedByReason: Record<string, number> = {};
  for (const [key, value] of excludedCounts) excludedByReason[key] = value;

  return {
    evalSet: {
      schemaVersion: EVAL_SET_SCHEMA_VERSION,
      evalSetVersion: options.evalSetVersion,
      dataset: AIHUB_DATASET_ID,
      corpusParserVersion: corpusParserVersion(corpus) ?? "UNKNOWN",
      generator: {
        tool: "similar:eval-draft",
        seed: options.seed,
        size: options.size,
        poolSize: options.poolSize,
        excludeFlags: sortQualityFlags(options.excludeFlags),
        allocation: "equal-grade-type",
      },
      queries,
    },
    summary: {
      corpusItems: corpus.items.length,
      eligible,
      excludedByReason,
      excludedTotal,
      cells: cells.map((cell) => ({
        cell,
        available: available.get(cell) ?? 0,
        allocated: allocation.get(cell) ?? 0,
      })),
      selected: selected.length,
      uniqueFirstCodes: firstCodes.size,
      uniqueCodes: allCodes.size,
      poolSizeDistribution: sortedNumericRecord(poolSizes),
      warnings,
    },
  };
}
