import type { DiagnosisSummary } from "shared-types";

/** 오답노트 목록의 진단 상태(PRD MYPAGE-7). recheck 신뢰도 낮음 / answer_with_notes 정답·개선점 / stalled 막힌 줄 있음 / no_stall 막힌 줄 없음. */
export type DiagnosisStatus = "recheck" | "answer_with_notes" | "stalled" | "no_stall";

/** 진단 상태 판정은 이 함수 하나로만 한다. 신뢰도가 낮으면 막힘·정답·막힘 없음 어느 것도 단정하지 않는다(DIAG-5). */
export function deriveDiagnosisStatus({
  stallLine,
  reachedAnswerWithNotes,
  isLowConfidence,
}: DiagnosisSummary): DiagnosisStatus {
  if (isLowConfidence) return "recheck";
  if (reachedAnswerWithNotes) return "answer_with_notes";
  if (stallLine !== null) return "stalled";
  return "no_stall";
}
