import { useEffect, useId, useRef } from "react";
import { Button } from "../../shared/ui/button/Button";
import { InfoRows } from "../../shared/ui/info-row/InfoRows";
import { InlineAlert } from "../../shared/ui/inline-alert/InlineAlert";
import { LoadingMark } from "../../shared/ui/loading-mark/LoadingMark";
import { Modal } from "../../shared/ui/modal/Modal";
import { NoticeBox } from "../../shared/ui/notice-box/NoticeBox";
import { BUTTON_ROW, PILL_TOUCH } from "../../shared/ui/page-shell/layoutStyles";
import { PanelDialog } from "../../shared/ui/panel-dialog/PanelDialog";
import { SCREEN_DESCRIPTION_STYLE } from "../../shared/ui/screen-title/ScreenTitle";
import { IMMEDIATE_REFUND_NOTICE, immediateRefundResultRows, immediateRefundRows } from "./immediateRefundRows";
import type { ImmediateRefundState } from "./useImmediateRefund";

interface ImmediateRefundModalProps {
  state: Exclude<ImmediateRefundState, { kind: "closed" }>;
  onSubmit: () => void;
  onClose: () => void;
}

/** 신청 중 라벨 — 두 버튼 모두 `disabled` + `aria-busy`. */
export const IMMEDIATE_REFUND_BUSY_LABEL = "처리하고 있어요";

/**
 * 즉시 해지·환불 견적 확인 → 결과(정책 2026-12 §2.1, 약관 v1.2 제6조의5 제2호·제6조의7). Figma 프레임 없음 — 결정 필요.
 * 견적·결과는 내용이 길어 `PanelDialog`(카드 `max-h` dvh + `overflow-y-auto`)를 쓴다 — `SubscriptionRequiredModal`·`GuardianWaitingDialog`와 같은 틀.
 * 단계마다 `key`를 달리해 새로 마운트해 초기 초점이 단계마다 다시 잡히게 한다.
 * - 불러오는 중·견적: X·Escape로 닫는다(처음 초점은 X — 되돌릴 수 없는 동작이라 덜 파괴적인 쪽). 신청 중에는 X·버튼 모두 비활성.
 * - 견적 조회 실패: 짧은 오류라 기존 `Modal icon="error"`(alertdialog) 그대로.
 * - 결과: 서버가 확정한 금액(`result.amount`)을 보여 준다. X 없이 "확인" 하나.
 */
export function ImmediateRefundModal({ state, onSubmit, onClose }: ImmediateRefundModalProps) {
  if (state.kind === "loading") {
    return (
      <PanelDialog key="loading" title="환불 예정 금액을 확인하고 있어요" onClose={onClose}>
        <div className="flex justify-center">
          <LoadingMark label="환불 예정 금액을 불러오는 중" />
        </div>
      </PanelDialog>
    );
  }
  if (state.kind === "loadError") {
    return <Modal key="loadError" icon="error" title="환불 예정 금액을 불러오지 못했어요" description={state.message} actionLabel="닫기" onAction={onClose} />;
  }
  if (state.kind === "done") return <ImmediateRefundResult key="done" state={state} onClose={onClose} />;
  return <ImmediateRefundQuote key="quote" state={state} onSubmit={onSubmit} onClose={onClose} />;
}

function ImmediateRefundQuote({
  state,
  onSubmit,
  onClose,
}: {
  state: Extract<ImmediateRefundState, { kind: "quote" }>;
  onSubmit: () => void;
  onClose: () => void;
}) {
  const { quote, submitting, error } = state;
  const backRef = useRef<HTMLButtonElement>(null);

  // 신청 중 두 버튼이 비활성이라 초점이 팝업 밖(body)으로 빠졌거나 비활성 버튼에 남았다면 "돌아가기"로 되돌린다(GuardianWaitingDialog와 같은 처리).
  useEffect(() => {
    if (submitting) return;
    const active = document.activeElement;
    if (active === null || active === document.body || (active instanceof HTMLButtonElement && active.disabled)) {
      backRef.current?.focus();
    }
  }, [submitting]);

  return (
    <PanelDialog title="즉시 해지하고 환불받을까요?" onClose={onClose} closeDisabled={submitting}>
      <InfoRows rows={immediateRefundRows(quote)} />
      <NoticeBox>
        {IMMEDIATE_REFUND_NOTICE.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </NoticeBox>
      <InlineAlert message={error} />
      <div className={BUTTON_ROW}>
        <Button ref={backRef} variant="pill-glass" className={PILL_TOUCH} disabled={submitting} aria-busy={submitting || undefined} onClick={onClose}>
          돌아가기
        </Button>
        <Button variant="pill-primary" className={PILL_TOUCH} disabled={submitting} aria-busy={submitting || undefined} onClick={onSubmit}>
          {submitting ? IMMEDIATE_REFUND_BUSY_LABEL : "즉시 해지·환불"}
        </Button>
      </div>
    </PanelDialog>
  );
}

function ImmediateRefundResult({ state, onClose }: { state: Extract<ImmediateRefundState, { kind: "done" }>; onClose: () => void }) {
  const messageId = useId();
  return (
    <PanelDialog title="즉시 해지·환불을 접수했어요" describedBy={messageId}>
      <p id={messageId} className={`${SCREEN_DESCRIPTION_STYLE} break-keep`}>
        {state.result.message}
      </p>
      <InfoRows rows={immediateRefundResultRows(state.result)} />
      <Button variant="primary" onClick={onClose}>
        확인
      </Button>
    </PanelDialog>
  );
}
