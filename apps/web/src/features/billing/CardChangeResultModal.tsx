import { Modal } from "../../shared/ui/modal/Modal";
import type { CardChangeOutcome } from "./cardChangeResult";

interface CardChangeResultModalProps {
  outcome: CardChangeOutcome;
  /** 8E "확인"·8F "취소하기" — 닫기. */
  onClose: () => void;
  /** 8F "다시하기" — 카드 변경 재시작. */
  onRetry: () => void;
}

/**
 * BILL-8E 카드 변경 완료(`513:861`, check) / BILL-8F 카드 변경 실패(`513:913`, warning 2버튼). 문구는 Figma 고정 문구 —
 * 서버 `failure.message`는 쓰지 않는다(D3-4).
 */
export function CardChangeResultModal({ outcome, onClose, onRetry }: CardChangeResultModalProps) {
  if (outcome === "succeeded") {
    return (
      <Modal
        icon="check"
        title="결제 카드가 변경되었어요"
        description="다음 결제일부터 새 카드로 결제돼요."
        actionLabel="확인"
        onAction={onClose}
      />
    );
  }
  return (
    // 주의: Figma 8F는 주 행동 "다시하기"가 **오른쪽**이다. Modal은 action 버튼이 왼쪽·cancel 버튼이 오른쪽이라
    // prop 이름과 의미를 뒤집어 넘긴다 — action = "취소하기"(닫기), cancel = "다시하기"(재시작).
    // 열릴 때 초점은 주 행동 "다시하기"에 둔다(`initialFocus="cancel"` = 오른쪽 버튼). 두 버튼 모두 brand-deep(DN-2).
    <Modal
      icon="warning"
      title="카드 변경이 완료되지 않았어요"
      description={"기존 카드로 계속 결제돼요.\n카드를 확인한 뒤 다시 시도해 주세요."}
      actionLabel="취소하기"
      onAction={onClose}
      cancelLabel="다시하기"
      onCancel={onRetry}
      cancelTone="action"
      initialFocus="cancel"
    />
  );
}
