import { renderMathText } from "../../shared/lib/katex/renderMathText";
import { Badge } from "../../shared/ui/badge/Badge";
import { ElevatedCard } from "../../shared/ui/card/ElevatedCard";
import { diagnosisSummaryText, type DiagnosisCardData } from "./diagnosisSummaryText";

interface DiagnosisCardProps {
  /** 실시간 진단과 저장된 진단(MYPAGE-8)을 모두 받는다. */
  diagnosis: DiagnosisCardData;
}

/**
 * `docs/COMPONENT_MAP.md` §2 `features/ai-solution/DiagnosisCard` — 진단(DIAG) 결과 4요소
 * (유효 구간·막힌 지점·오류 유형·관련 개념, DIAG-2)를 한 카드에 보여준다. 오류 없이 중단된
 * 경우(DIAG-4 "중단형")와 오류가 있는 경우(DIAG-4 "오류형")를 다른 문구로 안내하고, 진단
 * 신뢰도가 낮으면 완화 표현으로 전환한다(DIAG-5). 정답에 도달했지만 표기·논리 비약이 있으면
 * 정답임을 먼저 인정한다(DIAG-6).
 *
 * 이번 단계는 하드코딩된 목업 `Diagnosis`만 렌더링한다 — CAS 검증/오류 분류 백엔드 연동은
 * 4단계 범위다. 정확한 Figma 프레임이 아직 확인되지 않아, 톤·구조는 같은 feature의
 * `ResultCard`(확정 Figma 실측) 카드 스타일을 재사용했다.
 */
export function DiagnosisCard({ diagnosis }: DiagnosisCardProps) {
  const { errorTypeLabel, errorDetail, relatedConcepts } = diagnosis;

  return (
    <ElevatedCard className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-accent-purple text-[12px] leading-[16px] font-[590]">진단 결과</p>
        {errorTypeLabel ? (
          <Badge variant="tint-blue" size="chip">
            {errorTypeLabel}
          </Badge>
        ) : null}
      </div>

      <p className="text-label-primary text-[13px] leading-[18px] font-normal whitespace-pre-wrap">
        {diagnosisSummaryText(diagnosis)}
      </p>

      {errorDetail ? (
        <p className="text-label-secondary text-[13px] leading-[18px] font-normal whitespace-pre-wrap">
          {renderMathText(errorDetail)}
        </p>
      ) : null}

      {relatedConcepts.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {relatedConcepts.map((concept) => (
            <Badge key={concept} variant="tint-blue-flat" size="tag-sm">
              {concept}
            </Badge>
          ))}
        </div>
      ) : null}
    </ElevatedCard>
  );
}
