import { useNavigate } from "react-router";
import { Modal } from "../../shared/ui/modal/Modal";
import { OVERSEAS_REQUIRED_MODAL_COPY } from "./overseasConsentManageCopy";
import { OVERSEAS_CONSENT_SOLVE_RETURN, overseasConsentHref } from "./overseasConsentReturn";

interface OverseasConsentRequiredModalProps {
  /** "닫기". 호출 측이 해당 요청의 오류 상태를 정리한다. */
  onDismiss: () => void;
}

/**
 * 풀이 화면 AI 요청이 403 `overseas_consent_required`(AI 처리·해외 서버 저장 국외 이전 동의 철회·거부)로 막혔을 때의 팝업
 * (정책 2026-12 P1b). warning 2버튼: "동의하러 가기" → `/consent/overseas?returnTo=/solve/pencilcanvas`(저장 뒤 풀이 화면으로 돌아온다, P3-4. 오류 상태를 지우지 않고 이동한다 — 지우면
 * `/solve/landscape` 가드가 먼저 `/camera`로 보낸다, 결제 유도 팝업과 같은 이유) / "닫기". 되돌릴 수 없는 동작이 아니라 처음 초점은 주 버튼.
 * 철회(withdrawn)·거부(declined)는 같은 문구다. 결정 필요: Figma 프레임 없음(X-1).
 */
export function OverseasConsentRequiredModal({ onDismiss }: OverseasConsentRequiredModalProps) {
  const navigate = useNavigate();
  const copy = OVERSEAS_REQUIRED_MODAL_COPY;
  return (
    <Modal
      icon="warning"
      title={copy.title}
      description={copy.description}
      actionLabel={copy.actionLabel}
      onAction={() => void navigate(overseasConsentHref(OVERSEAS_CONSENT_SOLVE_RETURN))}
      cancelLabel={copy.cancelLabel}
      onCancel={onDismiss}
      cancelTone="action"
    />
  );
}
