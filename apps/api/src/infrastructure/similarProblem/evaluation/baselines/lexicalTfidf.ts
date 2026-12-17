import { compareCodeUnits } from "../../cli/normalizeAihubItems.core";
import type { NormalizedItem } from "../../normalizedItemSchema";
import { areaKeys2022, corpusParserVersion, sharesAny, type Corpus } from "../corpus";
import type { EvalSet } from "../evalSetSchema";
import { RUN_FORMAT_VERSION, type RunFile, type RunResult } from "../runFileSchema";
import { requireQueryItem, sortedQueries, type BaselineOptions } from "./standardMatch";

/**
 * 베이스라인 `lexical` — 문자 n-gram TF-IDF 코사인 유사도 (AI 없음, 외부 의존성 없음).
 *
 * - 대상 텍스트: problemText만(null이면 빈 벡터 → 결과 없음).
 * - 정규화: NFKC → toLowerCase → `$` 제거 → 연속 공백을 공백 하나로 → trim.
 * - 용어: 코드포인트(Array.from) 기준 2-gram과 3-gram(공백 포함).
 * - 가중치: tf' = 1 + ln(tf), idf = ln((1 + N) / (1 + df)) + 1, 문서 벡터 L2 정규화. N = 전체 코퍼스 문항 수.
 * - 검색: 역색인(포스팅) 누산으로 코사인을 계산한다(전체 쌍 비교 없음). 쿼리 자기 자신과 score ≤ 0은 제외.
 *   `restrictArea`면 쿼리와 2022 areaKey를 공유하는 문항만 남긴다.
 * - 정렬: score 내림차순(반올림 전 값) → itemId 코드 유닛 오름차순. 출력 score는 소수점 6자리 반올림.
 */
export const LEXICAL_DEFAULT_RUN_ID = "lexical-tfidf-v1";
export const LEXICAL_AREA_DEFAULT_RUN_ID = "lexical-tfidf-area-v1";
export const LEXICAL_NORMALIZATION = "NFKC|lowercase|strip-$|collapse-whitespace|trim";
export const LEXICAL_NGRAM = "char-2,3";

export function normalizeLexicalText(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/\$/g, "").replace(/\s+/g, " ").trim();
}

/** 정규화된 텍스트의 2-gram, 3-gram(코드포인트 기준, 등장 순서). */
export function charNgrams(normalized: string): string[] {
  const chars = Array.from(normalized);
  const grams: string[] = [];
  for (let i = 0; i < chars.length; i += 1) {
    if (i + 2 <= chars.length) grams.push(chars.slice(i, i + 2).join(""));
    if (i + 3 <= chars.length) grams.push(chars.slice(i, i + 3).join(""));
  }
  return grams;
}

interface DocVector {
  /** termId 오름차순. */
  terms: Int32Array;
  weights: Float64Array;
}

export interface LexicalIndex {
  /** docIndex → itemId (itemId 코드 유닛 순). */
  docIds: string[];
  docIndexById: Map<string, number>;
  docVectors: DocVector[];
  postingDocs: Int32Array[];
  postingWeights: Float64Array[];
  docAreaKeys: string[][];
}

export function buildLexicalIndex(corpus: Corpus): LexicalIndex {
  const docs = [...corpus.items].sort((a, b) => compareCodeUnits(a.itemId, b.itemId));
  const n = docs.length;
  const termIds = new Map<string, number>();
  const df: number[] = [];
  const docTermCounts: Map<number, number>[] = [];

  // 1패스: termId 부여(처음 본 순서), 문서별 tf, df.
  for (const doc of docs) {
    const counts = new Map<number, number>();
    const text = doc.problemText === null ? "" : normalizeLexicalText(doc.problemText);
    for (const gram of charNgrams(text)) {
      let termId = termIds.get(gram);
      if (termId === undefined) {
        termId = termIds.size;
        termIds.set(gram, termId);
        df.push(0);
      }
      counts.set(termId, (counts.get(termId) ?? 0) + 1);
    }
    for (const termId of counts.keys()) df[termId] = (df[termId] ?? 0) + 1;
    docTermCounts.push(counts);
  }

  const idf = df.map((d) => Math.log((1 + n) / (1 + d)) + 1);
  const docVectors: DocVector[] = docTermCounts.map((counts) => {
    const terms = Int32Array.from([...counts.keys()].sort((a, b) => a - b));
    const weights = new Float64Array(terms.length);
    let norm = 0;
    terms.forEach((termId, index) => {
      const w = (1 + Math.log(counts.get(termId) ?? 1)) * (idf[termId] ?? 0);
      weights[index] = w;
      norm += w * w;
    });
    const length = Math.sqrt(norm);
    if (length > 0) {
      for (let index = 0; index < weights.length; index += 1) weights[index] = (weights[index] ?? 0) / length;
    }
    return { terms, weights };
  });

  // 2패스: 포스팅(docIndex 오름차순).
  const postingDocs = df.map((d) => new Int32Array(d));
  const postingWeights = df.map((d) => new Float64Array(d));
  const cursor = new Int32Array(df.length);
  docVectors.forEach((vector, docIndex) => {
    vector.terms.forEach((termId, index) => {
      const at = cursor[termId] ?? 0;
      const docsArray = postingDocs[termId];
      const weightArray = postingWeights[termId];
      if (docsArray !== undefined && weightArray !== undefined) {
        docsArray[at] = docIndex;
        weightArray[at] = vector.weights[index] ?? 0;
      }
      cursor[termId] = at + 1;
    });
  });

  return {
    docIds: docs.map((doc) => doc.itemId),
    docIndexById: new Map(docs.map((doc, index) => [doc.itemId, index] as const)),
    docVectors,
    postingDocs,
    postingWeights,
    docAreaKeys: docs.map(areaKeys2022),
  };
}

export interface LexicalSearcher {
  search(query: NormalizedItem, depth: number, restrictArea: boolean): RunResult["ranked"];
}

export function createLexicalSearcher(index: LexicalIndex): LexicalSearcher {
  const n = index.docIds.length;
  const accumulator = new Float64Array(n);
  const touchedMark = new Uint8Array(n);
  return {
    search(query, depth, restrictArea) {
      const queryIndex = index.docIndexById.get(query.itemId);
      const vector = queryIndex === undefined ? undefined : index.docVectors[queryIndex];
      if (queryIndex === undefined || vector === undefined || vector.terms.length === 0) return [];
      const touched: number[] = [];
      vector.terms.forEach((termId, termIndex) => {
        const queryWeight = vector.weights[termIndex] ?? 0;
        const docs = index.postingDocs[termId];
        const weights = index.postingWeights[termId];
        if (docs === undefined || weights === undefined) return;
        for (let p = 0; p < docs.length; p += 1) {
          const docIndex = docs[p] ?? 0;
          if (touchedMark[docIndex] === 0) {
            touchedMark[docIndex] = 1;
            touched.push(docIndex);
          }
          accumulator[docIndex] = (accumulator[docIndex] ?? 0) + queryWeight * (weights[p] ?? 0);
        }
      });
      const queryAreas = restrictArea ? areaKeys2022(query) : [];
      const hits: { docIndex: number; score: number }[] = [];
      for (const docIndex of touched) {
        const score = accumulator[docIndex] ?? 0;
        accumulator[docIndex] = 0;
        touchedMark[docIndex] = 0;
        if (docIndex === queryIndex || score <= 0) continue;
        if (restrictArea && !sharesAny(queryAreas, index.docAreaKeys[docIndex] ?? [])) continue;
        hits.push({ docIndex, score });
      }
      // docIndex 순서 = itemId 코드 유닛 순서이므로 동점은 docIndex 오름차순으로 깬다.
      hits.sort((a, b) => b.score - a.score || a.docIndex - b.docIndex);
      return hits.slice(0, depth).map((hit) => ({
        itemId: index.docIds[hit.docIndex] ?? "",
        score: Math.round(hit.score * 1e6) / 1e6,
      }));
    },
  };
}

export interface LexicalOptions extends BaselineOptions {
  restrictArea: boolean;
}

export function runLexical(evalSet: EvalSet, corpus: Corpus, options: LexicalOptions): RunFile {
  const searcher = createLexicalSearcher(buildLexicalIndex(corpus));
  return {
    runFormatVersion: RUN_FORMAT_VERSION,
    runId: options.runId ?? (options.restrictArea ? LEXICAL_AREA_DEFAULT_RUN_ID : LEXICAL_DEFAULT_RUN_ID),
    description: options.restrictArea
      ? "lexical baseline: char 2/3-gram TF-IDF cosine over problemText, restricted to shared 2022 areaKey"
      : "lexical baseline: char 2/3-gram TF-IDF cosine over problemText",
    corpusParserVersion: corpusParserVersion(corpus) ?? evalSet.corpusParserVersion,
    params: {
      method: "lexical",
      depth: options.depth,
      restrictArea: options.restrictArea,
      ngram: LEXICAL_NGRAM,
      normalization: LEXICAL_NORMALIZATION,
    },
    results: sortedQueries(evalSet).map((query) => ({
      queryId: query.queryId,
      ranked: searcher.search(requireQueryItem(corpus, query.itemId), options.depth, options.restrictArea),
    })),
  };
}
