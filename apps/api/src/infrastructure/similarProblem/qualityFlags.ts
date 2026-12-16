import {
  sortQualityFlags,
  type AchievementStandard,
  type Difficulty,
  type ProblemType,
  type QualityFlag,
} from "./normalizedItemSchema";

/**
 * SP-1 품질 플래그 계산. 모든 규칙은 결정적이며, 플래그는 데이터를 설명할 뿐 문항을 제외하지 않는다
 * (제외 여부는 이후 단계에서 결정). DUPLICATE_ITEM_ID/ITEM_ID_FILENAME_MISMATCH는 파일 전체를 본
 * 뒤에만 알 수 있으므로 `cli/normalizeAihubItems.core.ts`의 후처리에서 붙인다.
 */

/**
 * SHORT_STEM 임계값: 공백을 모두 제거한 뒤 코드포인트 수가 이 값 미만이면 짧은 발문으로 본다.
 * 근거 데이터 없이 정한 보수적 초기값이다 — SP-2 평가셋으로 재조정.
 */
export const SHORT_STEM_MIN_CHARS = 10;

/**
 * 원본 이미지의 빈칸(□) 표기가 텍스트로 옮겨지며 남은 자리표시자 패턴.
 * 예: `$\square$1`, `\square 2`, `□3`. `$\square$는`처럼 뒤에 숫자가 없는 정상 빈칸 표기는 제외한다.
 */
export const PLACEHOLDER_PATTERNS: readonly RegExp[] = [/\\square\s*\}?\s*\$?\s*\d/u, /□\s*\d/u];

/** 발문이 선택지/보기를 참조한다는 신호. */
export const CHOICE_REFERENCE_REGEX = /다음\s*(?:보기\s*)?중|보기|<보기>|〈보기〉|고르(?:시오|면|라)|고른\s*것/u;

const CIRCLED_CHOICE_REGEX = /[①②③④⑤]/gu;
const KOREAN_CHOICE_MARKER_REGEX = /([ㄱㄴㄷㄹㅁ])\s*[.)]/gu;

export function countCodePointsWithoutWhitespace(text: string): number {
  return [...text.replace(/\s/gu, "")].length;
}

export function hasPlaceholder(text: string): boolean {
  return PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * 발문에 선택지 내용이 있는지 판단한다.
 * - 서로 다른 ①~⑤ 기호가 2개 이상, 또는
 * - 서로 다른 ㄱ~ㅁ 보기 표지(`ㄱ.`, `ㄴ)` 등)가 2개 이상, 또는
 * - 오답 텍스트가 1개 이상.
 * 알려진 거짓 음성: 해설/발문이 ①②를 풀이 단계 번호로 쓰는 경우 선택지가 있는 것으로 오인한다.
 */
export function hasChoiceContent(stem: string, wrongChoiceTexts: readonly string[]): boolean {
  if (wrongChoiceTexts.length > 0) {
    return true;
  }
  const circled = new Set(stem.match(CIRCLED_CHOICE_REGEX) ?? []);
  if (circled.size >= 2) {
    return true;
  }
  const koreanMarkers = new Set([...stem.matchAll(KOREAN_CHOICE_MARKER_REGEX)].map((match) => match[1]));
  return koreanMarkers.size >= 2;
}

/**
 * LaTeX 균형 검사(단일 패스). 다음 중 하나라도 해당하면 불균형:
 * - 이스케이프되지 않은 `$` 개수가 홀수
 * - `\[`와 `\]` 개수가 다름, `\(`와 `\)` 개수가 다름
 * - 이스케이프되지 않은 중괄호 깊이가 음수가 되거나 끝에서 0이 아님
 * - `\begin{` 개수와 `\end{` 개수가 다름
 * 백슬래시는 다음 한 글자를 소비한다(`\\`, `\$`, `\{` 등은 구분자로 세지 않음).
 */
export function isLatexUnbalanced(text: string): boolean {
  let dollars = 0;
  let openBracket = 0;
  let closeBracket = 0;
  let openParen = 0;
  let closeParen = 0;
  let depth = 0;
  let wentNegative = false;
  let begins = 0;
  let ends = 0;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "\\") {
      const next = text[index + 1];
      if (next === "[") openBracket += 1;
      else if (next === "]") closeBracket += 1;
      else if (next === "(") openParen += 1;
      else if (next === ")") closeParen += 1;
      else if (text.startsWith("begin{", index + 1)) begins += 1;
      else if (text.startsWith("end{", index + 1)) ends += 1;
      index += 1;
      continue;
    }
    if (char === "$") {
      dollars += 1;
    } else if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth < 0) {
        wentNegative = true;
      }
    }
  }

  return (
    dollars % 2 !== 0 ||
    openBracket !== closeBracket ||
    openParen !== closeParen ||
    wentNegative ||
    depth !== 0 ||
    begins !== ends
  );
}

export interface QualityFlagInput {
  problemText: string | null;
  answerText: string | null;
  wrongChoiceTexts: readonly string[];
  solutionText: string | null;
  difficulty: Difficulty | null;
  problemType: ProblemType | null;
  standards2015: readonly AchievementStandard[];
  standards2022: readonly AchievementStandard[];
  hasUnknownClassName: boolean;
}

/** 문항 단위 플래그(후처리 플래그 제외)를 계산해 QUALITY_FLAGS 순서로 돌려준다. */
export function computeItemQualityFlags(input: QualityFlagInput): QualityFlag[] {
  const flags: QualityFlag[] = [];

  if (input.problemText === null) flags.push("MISSING_PROBLEM");
  if (input.answerText === null) flags.push("MISSING_ANSWER");
  if (input.solutionText === null) flags.push("MISSING_SOLUTION");

  // 발문 기반 규칙은 발문이 있을 때만 판단한다(없으면 MISSING_PROBLEM이 이미 표시됨).
  if (input.problemText !== null) {
    if (countCodePointsWithoutWhitespace(input.problemText) < SHORT_STEM_MIN_CHARS) {
      flags.push("SHORT_STEM");
    }
    const referencesChoices = input.problemType === "객관식" || CHOICE_REFERENCE_REGEX.test(input.problemText);
    if (referencesChoices && !hasChoiceContent(input.problemText, input.wrongChoiceTexts)) {
      flags.push("CHOICES_REFERENCED_BUT_ABSENT");
    }
  }

  const texts = [input.problemText, input.answerText, ...input.wrongChoiceTexts, input.solutionText].filter(
    (text): text is string => text !== null,
  );
  if (texts.some(hasPlaceholder)) flags.push("PLACEHOLDER_IN_TEXT");
  if (texts.some(isLatexUnbalanced)) flags.push("UNBALANCED_LATEX");

  if (input.standards2022.length === 0) flags.push("NO_2022_STANDARD");
  if ([...input.standards2015, ...input.standards2022].some((s) => s.code === null || s.areaKey === null)) {
    flags.push("UNPARSEABLE_STANDARD_CODE");
  }
  if (input.difficulty === null || input.problemType === null) flags.push("INVALID_METADATA");
  if (input.hasUnknownClassName) flags.push("UNKNOWN_CLASS_NAME");

  return sortQualityFlags(flags);
}
