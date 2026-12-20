import { compareCodeUnits } from "../cli/normalizeAihubItems.core";
import { codes2022, gradeKey, type Corpus } from "./corpus";
import { acceptedPreviousEvalSetVersions, type EvalSet } from "./evalSetSchema";
import { blindCandidateOrder } from "./labelingSheet";
import { LABELS_SCHEMA_VERSION } from "./labelsFileSchema";

/**
 * SP-2.1 브라우저 라벨링 페이지에 넣을 데이터(순수 함수). 시각·난수 없이 입력만으로 결정된다(바이트 동일).
 * - 후보 순서는 SP-2 Markdown 시트와 같은 블라인드 시드 셔플(`blindCandidateOrder`), 후보 선정 사유(reason)는 넣지 않는다.
 * - 문항은 쿼리·후보로 참조된 것만 itemId 코드 유닛 순(중복 제거)으로 넣고, 오답 선지 텍스트는 넣지 않는다.
 * - SP-2.2(v2): `acceptedPreviousVersions` = 평가셋 계보의 이전 evalSetVersion(오래된 것부터). 페이지는 현재 버전 자동 저장이
 *   없을 때 이 버전들의 자동 저장을 읽기만 해서 이관하고, 이 버전들의 라벨 파일도 가져온다. 계보의 runId·depth는 넣지 않는다.
 */
export const LABELING_PAGE_VERSION = "sp2-labeling-page-v2";

/** SP-2 `LABELING_GUIDE`와 같은 뜻의 관련도 정의(페이지 상단 표시용). */
export const RELEVANCE_GUIDE = [
  {
    value: 2,
    label: "유사",
    description: "같은 개념/기능(같은 성취기준, 보통 같은 풀이 아이디어)이고 숫자·맥락·표면 형태만 다름. 좋은 추천.",
  },
  { value: 1, label: "관련", description: "같은 단원/영역이지만 다른 기능. 허용 가능한 대안." },
  { value: 0, label: "아님", description: "유사하지 않음(명시적 음성)." },
] as const;

export const LABELING_GUIDE_INTRO = [
  "PocketQ에서 \"유사 문제\"는 쿼리 문항과 같은 개념/기능(같은 성취기준, 보통 같은 풀이 아이디어)을 다루면서 숫자·맥락·표면 형태가 다른 문항이다.",
  "같은 문항이 아니며, 같은 단원의 아무 문항도 아니다.",
  "쿼리의 모든 후보에 라벨을 붙여야 그 쿼리가 가져오기 대상이 된다(라벨 안 된 후보는 채점에서 0으로 계산된다).",
] as const;

export interface LabelingPageQuery {
  queryId: string;
  itemId: string;
  candidateItemIds: string[];
}

export interface LabelingPageItem {
  itemId: string;
  grade: string;
  problemType: string;
  difficulty: string;
  codes2022: string[];
  problemText: string | null;
  answerText: string | null;
  solutionText: string | null;
}

export interface LabelingPageData {
  pageVersion: typeof LABELING_PAGE_VERSION;
  labelsSchemaVersion: typeof LABELS_SCHEMA_VERSION;
  evalSetVersion: string;
  corpusParserVersion: string;
  /** 계보의 이전 evalSetVersion(오래된 것부터, 현재 버전 제외). 보강하지 않은 평가셋이면 []. */
  acceptedPreviousVersions: string[];
  guide: {
    intro: string[];
    relevance: { value: 0 | 1 | 2; label: string; description: string }[];
  };
  queries: LabelingPageQuery[];
  items: LabelingPageItem[];
}

export function buildLabelingPageData(evalSet: EvalSet, corpus: Corpus, seed: string): LabelingPageData {
  const queries = evalSet.queries.map((query) => ({
    queryId: query.queryId,
    itemId: query.itemId,
    candidateItemIds: blindCandidateOrder(query, seed),
  }));
  const referenced = new Set<string>();
  for (const query of queries) {
    referenced.add(query.itemId);
    for (const itemId of query.candidateItemIds) referenced.add(itemId);
  }
  const items: LabelingPageItem[] = [];
  for (const itemId of [...referenced].sort(compareCodeUnits)) {
    const item = corpus.byId.get(itemId);
    if (item === undefined) continue;
    items.push({
      itemId,
      grade: gradeKey(item),
      problemType: item.problemType ?? "UNKNOWN",
      difficulty: item.difficulty ?? "UNKNOWN",
      codes2022: codes2022(item),
      problemText: item.problemText,
      answerText: item.answerText,
      solutionText: item.solutionText,
    });
  }
  return {
    pageVersion: LABELING_PAGE_VERSION,
    labelsSchemaVersion: LABELS_SCHEMA_VERSION,
    evalSetVersion: evalSet.evalSetVersion,
    corpusParserVersion: evalSet.corpusParserVersion,
    acceptedPreviousVersions: acceptedPreviousEvalSetVersions(evalSet),
    guide: {
      intro: [...LABELING_GUIDE_INTRO],
      relevance: RELEVANCE_GUIDE.map((entry) => ({ value: entry.value, label: entry.label, description: entry.description })),
    },
    queries,
    items,
  };
}
