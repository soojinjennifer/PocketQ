import type { Diagnosis } from "shared-types";

/** 진단 카드가 읽는 값만 담는다. 실시간 `Diagnosis`와 저장된 `SavedDiagnosis`가 모두 맞는다. */
export type DiagnosisCardData = Pick<
  Diagnosis,
  | "lastValidLine"
  | "stallLine"
  | "errorTypeLabel"
  | "errorDetail"
  | "relatedConcepts"
  | "reachedAnswerWithNotes"
  | "isLowConfidence"
>;

/** 신뢰도가 낮은 진단(DIAG-5): 막힘·정답을 단정하지 않고 다시 볼 곳만 권한다. */
function lowConfidenceText({ stallLine, reachedAnswerWithNotes }: DiagnosisCardData): string {
  const lead = "이 부분을 다시 확인해 볼까요?";
  if (reachedAnswerWithNotes) return `${lead} 표기나 전개 과정에 다듬을 곳이 있을 수 있어요.`;
  if (stallLine !== null) return `${lead} ${stallLine}번째 줄을 한 번 더 살펴보면 좋겠어요.`;
  return `${lead} 풀이 과정을 한 번 더 살펴보면 좋겠어요.`;
}

/**
 * 진단 카드의 요약 문장. `lastValidLine`이 0이면 "0번째 줄"을, `stallLine`이 없으면 막힌 줄 번호를 말하지 않는다.
 */
export function diagnosisSummaryText(diagnosis: DiagnosisCardData): string {
  const { lastValidLine, stallLine, errorTypeLabel, reachedAnswerWithNotes, isLowConfidence } = diagnosis;
  if (isLowConfidence) return lowConfidenceText(diagnosis);
  if (reachedAnswerWithNotes) {
    return "정답입니다! 다만 표기나 전개 과정에서 조금 더 다듬을 부분이 있어요.";
  }
  // "중단형"(DIAG-4): 오류는 없지만 다음 단계를 몰라 멈춘 경우.
  if (stallLine === null && errorTypeLabel === null) {
    return lastValidLine > 0
      ? `${lastValidLine}번째 줄까지 정확해요. 다음 단계를 함께 볼까요?`
      : "다음 단계를 함께 볼까요?";
  }
  const validPart = lastValidLine > 0 ? `${lastValidLine}번째 줄까지 정확합니다. ` : "";
  if (stallLine === null) return `${validPart}풀이 과정에서 다시 볼 부분이 있어요.`;
  return `${validPart}${stallLine === 1 ? "첫 번째" : `${stallLine}번째`} 줄에서 막혔어요.`;
}
