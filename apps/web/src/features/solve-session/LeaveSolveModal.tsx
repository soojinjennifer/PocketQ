import { Modal } from "../../shared/ui/modal/Modal";

interface LeaveSolveModalProps {
  onLeave: () => void;
  onStay: () => void;
}

/**
 * 풀이 작업 중에 로고를 눌렀을 때의 확인 팝업(오너 결정 D-4, 초기 포커스는 "계속 풀기"). 열림 상태는
 * `useLeaveSolve`가 갖는다. 반드시 페이지의 `ModalScope` overlay에 둔다 — `SolveHeader`처럼 배경 안에 두면
 * 팝업이 배경 `inert`에 함께 갇혀 버튼이 눌리지 않는다.
 */
export function LeaveSolveModal({ onLeave, onStay }: LeaveSolveModalProps) {
  return (
    <Modal
      icon="error"
      title="홈으로 갈까요?"
      description="지금 풀던 내용은 저장되지 않아요."
      actionLabel="홈으로"
      onAction={onLeave}
      cancelLabel="계속 풀기"
      onCancel={onStay}
      initialFocus="cancel"
    />
  );
}
