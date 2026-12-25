import type { ComponentProps } from "react";
import type { DiagnosisSummary } from "shared-types";
import { deriveDiagnosisStatus, type DiagnosisStatus } from "../../shared/lib/solve/deriveDiagnosisStatus";
import { Badge } from "../../shared/ui/badge/Badge";

const STATUS_BADGE: Record<DiagnosisStatus, { label: string; variant: ComponentProps<typeof Badge>["variant"] }> = {
  recheck: { label: "다시 확인해 볼 곳 있음", variant: "status-neutral" },
  answer_with_notes: { label: "정답, 다듬을 곳 있음", variant: "status-green" },
  stalled: { label: "막힌 지점 있음", variant: "status-red" },
  no_stall: { label: "막힌 줄 없음", variant: "status-neutral" },
};

/** 오답노트 행의 진단 상태 배지(MYPAGE-7, Figma `622:22`). 좁아져도 줄어들지 않는다. */
export function DiagnosisStatusBadge({ diagnosis }: { diagnosis: DiagnosisSummary }) {
  const { label, variant } = STATUS_BADGE[deriveDiagnosisStatus(diagnosis)];
  return (
    <Badge variant={variant} size="tag-sm" className="shrink-0 whitespace-nowrap">
      {label}
    </Badge>
  );
}
