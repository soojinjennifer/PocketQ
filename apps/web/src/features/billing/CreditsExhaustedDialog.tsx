import { useId } from "react";
import { Button } from "../../shared/ui/button/Button";
import { InfoRows } from "../../shared/ui/info-row/InfoRows";
import { CENTERED_PILL, FOOTNOTE } from "../../shared/ui/page-shell/layoutStyles";
import { PanelDialog } from "../../shared/ui/panel-dialog/PanelDialog";
import {
  BASIC_START_LABEL,
  CREDIT_CHARGE_CLOSED_NOTICE,
  CREDIT_CHARGE_LABEL,
  CREDITS_EXHAUSTED_NOTICE,
  CREDITS_EXHAUSTED_TITLE,
  creditsExhaustedRows,
} from "./credits/creditPaywallCopy";

interface CreditsExhaustedDialogProps {
  /** 남은 크레딧(서버 값). 모르면 null — 행을 그리지 않는다. */
  balance: number | null;
  /** 문제 1개 차감 크레딧(서버 값). 모르면 null — 행을 그리지 않는다. */
  creditsPerProblem: number | null;
  /** false면 충전하기 버튼 없음(크레딧 충전이 명시적으로 닫힘). */
  canCharge: boolean;
  /** Basic 결제가 열려 있을 때만 "Basic으로 시작하기"(12D-b `617:1837`는 없음). */
  showBasic: boolean;
  onCharge: () => void;
  onStartBasic: () => void;
  /** X·Escape. */
  onDismiss: () => void;
}

/**
 * 크레딧 부족 팝업(Figma BILL-12D `617:1813`, Basic 닫힘 12D-b `617:1837`). 순서: InfoRows → 하단 안내(설명 `aria-describedby`) →
 * 충전 닫힘이면 안내 앞에 "지금은 크레딧을 충전할 수 없어요." →
 * 충전하기(primary) → Basic으로 시작하기(pill-glass, 가운데). 간격은 `PanelCard form` gap 16 그대로.
 */
export function CreditsExhaustedDialog({
  balance,
  creditsPerProblem,
  canCharge,
  showBasic,
  onCharge,
  onStartBasic,
  onDismiss,
}: CreditsExhaustedDialogProps) {
  const noticeId = useId();
  const rows = creditsExhaustedRows({ balance, creditsPerProblem });
  return (
    <PanelDialog title={CREDITS_EXHAUSTED_TITLE} describedBy={noticeId} onClose={onDismiss}>
      {rows.length > 0 ? <InfoRows rows={rows} /> : null}
      <p id={noticeId} className={`${FOOTNOTE} break-keep`}>
        {canCharge ? CREDITS_EXHAUSTED_NOTICE : `${CREDIT_CHARGE_CLOSED_NOTICE} ${CREDITS_EXHAUSTED_NOTICE}`}
      </p>
      {canCharge ? (
        <Button variant="primary" onClick={onCharge}>
          {CREDIT_CHARGE_LABEL}
        </Button>
      ) : null}
      {showBasic ? (
        <Button variant="pill-glass" className={CENTERED_PILL} onClick={onStartBasic}>
          {BASIC_START_LABEL}
        </Button>
      ) : null}
    </PanelDialog>
  );
}
