import { Modal } from "../../shared/ui/modal/Modal";
import { AI_WITHDRAW_CONFIRM_COPY } from "./overseasConsentManageCopy";

interface AiWithdrawConfirmModalProps {
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * AI 처리 동의 철회 확인(BILL-8C Popup `510:949` 패턴 — warning, 두 버튼 brand-deep). 되돌리기 어려운 동작이라 처음 초점은 "취소".
 * 확인하면 호출부가 팝업을 바로 닫고 카드에서 처리 중을 보인다(Modal에 busy 슬롯 없음). 결정 필요: Figma 프레임 없음(X-1).
 */
export function AiWithdrawConfirmModal({ onConfirm, onCancel }: AiWithdrawConfirmModalProps) {
  const copy = AI_WITHDRAW_CONFIRM_COPY;
  return (
    <Modal
      icon="warning"
      title={copy.title}
      description={copy.description}
      actionLabel={copy.actionLabel}
      onAction={onConfirm}
      cancelLabel={copy.cancelLabel}
      onCancel={onCancel}
      cancelTone="action"
      initialFocus="cancel"
    />
  );
}
