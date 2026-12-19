import { useEffect, useId, useRef } from "react";
import { Button } from "../../shared/ui/button/Button";
import { PanelCard } from "../../shared/ui/card/PanelCard";
import { CenteredScreen } from "../../shared/ui/centered-screen/CenteredScreen";
import { Logo } from "../../shared/ui/logo/Logo";
import { Modal } from "../../shared/ui/modal/Modal";
import { ModalScope } from "../../shared/ui/modal-scope/ModalScope";
import { FLOW_CARD, SUBHEADLINE } from "../../shared/ui/page-shell/layoutStyles";
import { ScreenTitle } from "../../shared/ui/screen-title/ScreenTitle";
import { Spinner } from "../../shared/ui/spinner/Spinner";
import { SECONDARY_LINK_STYLE } from "../../shared/ui/text-link/textLinkStyle";
import { ConsentChecklist } from "./ConsentChecklist";
import {
  CONSENT_GATE_COPY,
  consentGateDescriptionFor,
  DECLINE_CONFIRM_DIALOG_COPY,
  UNDER_AGE_DIALOG_COPY,
} from "./consentGateCopy";
import { useAuthActions } from "./useAuthActions";
import { useSignupConsent } from "./useSignupConsent";

interface SignupConsentGateProps {
  /** 저장 전 `user_metadata` — 동의 이력을 이어 붙인다. */
  currentMetadata?: unknown;
  /** 저장 응답으로 동의가 확인되면 호출한다(R5). `ProtectedRoute`가 같은 경로에서 원래 화면을 렌더한다. */
  onConsented: (userId: string) => void;
}

/**
 * 가입 동의 게이트(Gate A, AUTH-11 — Figma AUTH-G1 `601:1545`). `ProtectedRoute`가 동의 기록이 완전하지 않은 사용자에게 원래 화면
 * 대신 렌더한다. 경로 이동은 없다. 개정 시행 뒤 구버전 동의자를 막는 재동의 모드(AUTH-G2)는 두지 않는다(일괄 재동의 폐지,
 * `docs/legal/POLICY_2026-12.md` §5).
 *
 * 로고(small, 카드 위 가운데 — 결정 필요: 인증 화면 공용 왼쪽 위 헤더가 없다) 아래 560px `PanelCard form`(p 24·gap 16·radius 16,
 * 카드 `601:1551`) 한 장에 위에서부터 제목·설명(`ScreenTitle` title2) → 연령 2택 → 필수 2항목(plain) → 오류 → 주 버튼 → 보조 링크.
 *
 * - 팝업은 `ModalScope`의 `overlay`에 둔다. 열린 동안 배경(로고·카드)이 `inert`이고, 닫히면 팝업을 연 컨트롤로 포커스가 돌아간다.
 * - 만 14세 미만을 고르면 안내 팝업(G2b `601:1833`, 삭제하고 나가기 / 취소). 취소하면 연령 선택이 비워진다.
 * - "동의하지 않고 나가기": 구버전(2026-10-29)은 기존 게이트의 "다른 계정으로 로그인"과 같은 동작(로그아웃 → `/login`). 개정본(2026-12-30~)은
 *   확인 팝업(삭제하고 나가기 / 돌아가기, 처음 초점 "돌아가기") 뒤 계정을 지운다(D-13 — 소셜 가입은 복귀 순간 계정이 이미 만들어진다).
 *   삭제 중에는 카드 전체가 비활성이고 "계정을 삭제하는 중"(`role=status`)을 보인다.
 * - 개정본 행(약관 v1.2·수집이용·국외 이전 표와 두 묶음)은 `ConsentChecklist`가 버전으로 고른다.
 * - 소셜 버튼 앞에서 받은 사전 동의(A안)가 이 탭에 있으면 게이트 대신 진행 표시만 보이고 바로 저장한다(실패하면 게이트로).
 */
export function SignupConsentGate({ currentMetadata, onConsented }: SignupConsentGateProps) {
  const {
    policyVersion,
    consent,
    updateConsent,
    isComplete,
    isSubmitting,
    isBusy,
    errorMessage,
    submit,
    dialog,
    closeDialog,
    deleteAndLeave,
    isDeleting,
    applyingPending,
    requestDecline,
    confirmDecline,
  } = useSignupConsent({ currentMetadata, onConsented });
  const { signOut } = useAuthActions();
  const copy = CONSENT_GATE_COPY;
  const hintId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const declineRef = useRef<HTMLButtonElement>(null);
  const deletingRef = useRef<HTMLDivElement>(null);
  const wasDeletingRef = useRef(false);

  // A-1: 경로 이동 없이 내용이 바뀌므로, 스크린리더가 화면 전환을 알 수 있게 제목으로 포커스를 옮긴다.
  useEffect(() => {
    headingRef.current?.focus();
  }, [applyingPending]);

  // P3-1: 삭제가 시작되면 버튼이 모두 비활성이 되어 초점을 잃는다 — 진행 표시(`tabIndex=-1`)로 옮기고,
  // 실패해 다시 고를 수 있게 되면 "동의하지 않고 나가기"로 되돌린다(오류 문구는 `role=alert`가 읽는다).
  // 확인 팝업이 닫힌 같은 커밋에는 배경이 아직 `inert`라(ModalScope가 다음 렌더에서 푼다) 한 틱 뒤에 옮긴다.
  // 만 14세 미만 삭제는 팝업이 열린 채 진행되고 실패하면 팝업이 닫히며 ModalScope가 선택지로 초점을 돌려준다 — 그 경로는 건드리지 않는다.
  const deletingWithoutDialog = isDeleting && dialog === "none";
  useEffect(() => {
    const target = deletingWithoutDialog
      ? deletingRef.current
      : wasDeletingRef.current && !isDeleting
        ? declineRef.current
        : null;
    wasDeletingRef.current = deletingWithoutDialog || (wasDeletingRef.current && isDeleting);
    if (!target) return;
    const timer = window.setTimeout(() => target.focus());
    return () => window.clearTimeout(timer);
  }, [deletingWithoutDialog, isDeleting]);

  const overlay =
    dialog === "under-age" ? (
      <Modal
        icon="warning"
        title={UNDER_AGE_DIALOG_COPY.title}
        description={UNDER_AGE_DIALOG_COPY.description}
        actionLabel={UNDER_AGE_DIALOG_COPY.actionLabel}
        onAction={() => void deleteAndLeave()}
        cancelLabel={UNDER_AGE_DIALOG_COPY.cancelLabel}
        onCancel={closeDialog}
        initialFocus="cancel"
        cancelTone="action"
      />
    ) : dialog === "decline-confirm" ? (
      <Modal
        icon="warning"
        title={DECLINE_CONFIRM_DIALOG_COPY.title}
        description={DECLINE_CONFIRM_DIALOG_COPY.description}
        actionLabel={DECLINE_CONFIRM_DIALOG_COPY.actionLabel}
        onAction={confirmDecline}
        cancelLabel={DECLINE_CONFIRM_DIALOG_COPY.cancelLabel}
        onCancel={closeDialog}
        initialFocus="cancel"
        cancelTone="action"
      />
    ) : null;

  if (applyingPending) {
    // 사전 동의를 저장하는 동안 — 게이트 내용을 그리지 않는다(이미 동의한 내용을 다시 묻지 않는다).
    return (
      <CenteredScreen>
        <Spinner label="가입 동의를 저장하는 중" />
      </CenteredScreen>
    );
  }

  return (
    <ModalScope overlay={overlay}>
      <CenteredScreen>
        <Logo size="small" />

        <PanelCard variant="form" className={FLOW_CARD}>
          <ScreenTitle title={copy.title} description={consentGateDescriptionFor(policyVersion)} headingRef={headingRef} />

          <ConsentChecklist
            value={consent}
            onChange={updateConsent}
            policyVersion={policyVersion}
            variant="plain"
            disabled={isBusy}
            hintId={hintId}
          />

          <div role="alert" className={`empty:hidden ${SUBHEADLINE}`}>
            {errorMessage ? <span className="text-accent-orange">{errorMessage}</span> : null}
          </div>

          {/* 저장 중 표시는 버튼 안에서 한다(비활성 회색 면 + `aria-busy`). 공용 Button에 스피너 슬롯은 없다. */}
          <Button
            type="button"
            variant="primary"
            disabled={isBusy || !isComplete}
            aria-busy={isSubmitting}
            aria-describedby={isComplete ? undefined : hintId}
            onClick={() => void submit()}
          >
            {copy.submitLabel}
          </Button>

          <div className="flex justify-center">
            <button
              ref={declineRef}
              type="button"
              className={SECONDARY_LINK_STYLE}
              disabled={isBusy}
              onClick={() => {
                if (!requestDecline()) void signOut();
              }}
            >
              {copy.declineLabel}
            </button>
          </div>

          {deletingWithoutDialog ? (
            <div ref={deletingRef} tabIndex={-1} className="flex justify-center outline-none">
              <Spinner label={DECLINE_CONFIRM_DIALOG_COPY.deleting} />
            </div>
          ) : null}
        </PanelCard>
      </CenteredScreen>
    </ModalScope>
  );
}
