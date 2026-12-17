import type { NormalizedItem } from "../normalizedItemSchema";
import { codes2022, gradeKey, type Corpus } from "./corpus";
import type { EvalQuery, EvalSet } from "./evalSetSchema";
import { deriveSeed, mulberry32, seededShuffle } from "./prng";

/**
 * 사람 라벨러용 Markdown 시트. 실제 문항 텍스트가 들어가므로 git 무시 디렉터리(`data/aihub/`)에만 쓴다.
 * 후보는 시드 셔플 순서로 보여 주고 후보 선정 사유(reason)는 숨긴다(블라인드). 성취기준 코드는 표시한다.
 * 라벨은 시트가 아니라 초안 JSON의 `labels`/`labeler`/`labeledAt`을 직접 편집해 기록한다.
 */
export const LABELING_GUIDE = [
  "## 라벨 기준",
  "",
  "PocketQ에서 \"유사 문제\"는 쿼리 문항과 **같은 개념/기능**(같은 성취기준, 보통 같은 풀이 아이디어)을 다루면서",
  "숫자·맥락·표면 형태가 다른 문항이다. **같은 문항이 아니며, 같은 단원의 아무 문항도 아니다.**",
  "",
  "- `2` = 유사(similar): 같은 기능, 좋은 추천.",
  "- `1` = 관련(related): 같은 단원/영역이지만 다른 기능, 허용 가능한 대안.",
  "- `0` = 유사하지 않음(not similar): 명시적 음성.",
  "",
  "라벨은 초안 JSON의 각 쿼리 `labels`에 `{ \"itemId\": ..., \"relevance\": 0|1|2 }`로 넣고 `labeler`, `labeledAt`(YYYY-MM-DD)을 채운다.",
].join("\n");

/**
 * 블라인드 후보 순서(시드 셔플). Markdown 시트와 HTML 라벨링 페이지가 같은 순서를 쓴다.
 */
export function blindCandidateOrder(query: Pick<EvalQuery, "queryId" | "candidates">, seed: string): string[] {
  return seededShuffle(
    (query.candidates ?? []).map((candidate) => candidate.itemId),
    mulberry32(deriveSeed(seed, "sheet", query.queryId)),
  );
}

function oneLine(text: string | null): string {
  return text === null ? "(없음)" : text.replace(/\s*\n\s*/g, " ").trim();
}

function blockQuote(text: string | null): string {
  if (text === null) return "> (없음)";
  return text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
}

function describe(item: NormalizedItem): string {
  const codes = codes2022(item);
  return `학년: ${gradeKey(item)} · 유형: ${item.problemType ?? "UNKNOWN"} · 난이도: ${item.difficulty ?? "UNKNOWN"} · 2022 코드: ${
    codes.length === 0 ? "(없음)" : codes.join(", ")
  }`;
}

export function renderLabelingSheet(evalSet: EvalSet, corpus: Corpus, seed: string): string {
  const lines: string[] = [
    `# 유사 문제 라벨링 시트 — ${evalSet.evalSetVersion}`,
    "",
    "로컬 전용(실제 문항 텍스트 포함). 커밋 금지.",
    "",
    LABELING_GUIDE,
    "",
  ];
  for (const query of evalSet.queries) {
    const item = corpus.byId.get(query.itemId);
    lines.push(`## ${query.queryId}`, "");
    lines.push(`- itemId: ${query.itemId}`);
    if (item === undefined) {
      lines.push("- (코퍼스에 없는 문항)", "");
      continue;
    }
    lines.push(`- ${describe(item)}`, "", "문항:", "", blockQuote(item.problemText), "", "정답:", "", blockQuote(item.answerText), "");
    lines.push("### 후보", "");
    const candidates = blindCandidateOrder(query, seed);
    candidates.forEach((candidateId, index) => {
      const candidate = corpus.byId.get(candidateId);
      lines.push(`${index + 1}. itemId: ${candidateId}`);
      if (candidate !== undefined) {
        lines.push(`   - ${describe(candidate)}`);
        lines.push(`   - 문항: ${oneLine(candidate.problemText)}`);
      }
      lines.push("   - relevance: ");
    });
    lines.push("");
  }
  return `${lines.join("\n").replace(/\n+$/, "")}\n`;
}
