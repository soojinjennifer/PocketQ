import { Modal } from "../../shared/ui/modal/Modal";

interface CancelSubscriptionModalProps {
  /** "1월 29일"(서버 `currentPeriodLastDay`). 없으면 날짜 없이 안내한다. */
  untilLabel: string | null;
  /** "해지 예약하기" — 해지 API(훅이 중복 호출을 막는다). */
  onConfirm: () => void;
  /** "구독 계속하기" — 닫기. */
  onKeep: () => void;
}

/**
 * BILL-8C 해지 확인 모달(Popup Type=결제 `510:949`) — warning 아이콘(brand "!"), 두 버튼 모두 brand-deep(`cancelTone="action"`, DN-2).
 * 되돌리기 어려운 동작이라 열릴 때 초점은 "구독 계속하기"(`initialFocus="cancel"`, 오너 확정). 배경 inert는 page의 `AppPageShell`.
 * 설명은 Figma 2문단 그대로 `\n`으로 줄을 고정한다(Modal 설명 `whitespace-pre-line`, 사후 검수 MUST).
 */
export function CancelSubscriptionModal({ untilLabel, onConfirm, onKeep }: CancelSubscriptionModalProps) {
  return (
    <Modal
      icon="warning"
      title="구독을 해지할까요?"
      description={
        untilLabel
          ? `${untilLabel}까지 이용할 수 있고,\n이후 결제는 진행되지 않아요.`
          : "이후 결제는 진행되지 않아요."
      }
      actionLabel="해지 예약하기"
      onAction={onConfirm}
      cancelLabel="구독 계속하기"
      onCancel={onKeep}
      cancelTone="action"
      initialFocus="cancel"
    />
  );
}
