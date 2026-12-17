import { useEffect, useId, useRef } from "react";
import { LEGAL_REVISION_SUMMARY_LINES } from "../../shared/lib/legal/legalRevision";
import { Button } from "../../shared/ui/button/Button";
import { PanelCard } from "../../shared/ui/card/PanelCard";
import { CenteredScreen } from "../../shared/ui/centered-screen/CenteredScreen";
import { Logo } from "../../shared/ui/logo/Logo";
import { MenuRow } from "../../shared/ui/menu-row/MenuRow";
import { Modal } from "../../shared/ui/modal/Modal";
import { ModalScope } from "../../shared/ui/modal-scope/ModalScope";
import { NoticeBox } from "../../shared/ui/notice-box/NoticeBox";
import { FLOW_CARD, SUBHEADLINE } from "../../shared/ui/page-shell/layoutStyles";
import { ScreenTitle } from "../../shared/ui/screen-title/ScreenTitle";
import { TEXT_LINK_STYLE } from "../../shared/ui/text-link/textLinkStyle";
import { ConsentChecklist } from "./ConsentChecklist";
import {
  CONSENT_GATE_COPY,
  DECLINE_DIALOG_COPY,
  RECONSENT_COMPARE_LINKS,
  UNDER_AGE_DIALOG_COPY,
} from "./consentGateCopy";
import type { ConsentGateMode } from "./signupConsent";
import { useAuthActions } from "./useAuthActions";
import { useSignupConsent } from "./useSignupConsent";

/** 보조 동작("동의하지 않고 나가기"·"동의하지 않아요") — 44px 행의 텍스트 링크 버튼. */
const SECONDARY_LINK_STYLE = `${TEXT_LINK_STYLE} inline-flex min-h-11 items-center`;

interface SignupConsentGateProps {
  /** `initial`: 동의 기록 없음(AUTH-G1). `reconsent`: 구버전 동의(AUTH-G2). 기본 `initial`. */
  mode?: ConsentGateMode;
  /** 저장 전 `user_metadata` — 동의 이력을 이어 붙인다. */
  currentMetadata?: unknown;
  /** 저장 응답으로 동의가 확인되면 호출한다(R5). `ProtectedRoute`가 같은 경로에서 원래 화면을 렌더한다. */
  onConsented: (userId: string) => void;
}

/**
 * 가입 동의 게이트(Gate A, AUTH-11 — Figma AUTH-G1 `601:1545`)·재동의 게이트(AUTH-12 — AUTH-G2 `601:1615`, 세로 `601:1766`).
 * `ProtectedRoute`가 동의가 유효하지 않은 사용자에게 원래 화면 대신 렌더한다. 경로 이동은 없다.
 *
 * 로고(small, 카드 위 가운데 — 결정 필요: 인증 화면 공용 왼쪽 위 헤더가 없다) 아래 560px `PanelCard form`(p 24·gap 16·radius 16,
 * 카드 `601:1551`·`601:1621`) 한 장에 위에서부터 제목·설명(`ScreenTitle` title2) → [재동의: 개정 요약 `NoticeBox` + 비교 `MenuRow`]
 * → 연령 2택 → 필수 2항목(plain) → 오류 → 주 버튼 → 보조 링크.
 *
 * - 팝업은 `ModalScope`의 `overlay`에 둔다. 열린 동안 배경(로고·카드)이 `inert`이고, 닫히면 팝업을 연 컨트롤로 포커스가 돌아간다.
 * - 만 14세 미만을 고르면 "준비 중" 팝업(G2b `601:1833`, 삭제하고 나가기 / 취소). 취소하면 연령 선택이 비워진다.
 * - 최초 모드 "동의하지 않고 나가기"는 기존 게이트의 "다른 계정으로 로그인"과 같은 동작(로그아웃 → `/login`)이다.
 * - 재동의 모드 "동의하지 않아요"는 확인 팝업(`601:1816`, 계정 삭제 / 로그아웃)을 연다.
 */
export function SignupConsentGate({ mode = "initial", currentMetadata, onConsented }: SignupConsentGateProps) {
  const {
    consent,
    updateConsent,
    isComplete,
    isSubmitting,
    isBusy,
    errorMessage,
    submit,
    dialog,
    openDeclineDialog,
    closeDialog,
    deleteAndLeave,
  } = useSignupConsent({ mode, currentMetadata, onConsented });
  const { signOut } = useAuthActions();
  const copy = CONSENT_GATE_COPY[mode];
  const hintId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const declineButtonRef = useRef<HTMLButtonElement>(null);

  // A-1: 경로 이동 없이 내용이 바뀌므로, 스크린리더가 화면 전환을 알 수 있게 제목으로 포커스를 옮긴다.
  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  const handleDecline =
    mode === "reconsent"
      ? () => {
          // 클릭으로 버튼에 포커스가 가지 않는 브라우저(Safari)에서도 `ModalScope`가 닫힐 때 이 버튼으로 돌아오게 한다.
          declineButtonRef.current?.focus();
          openDeclineDialog();
        }
      : () => void signOut();

  const overlay =
    dialog === "under-age" ? (
      <Modal
        icon="warning"
        title={UNDER_AGE_DIALOG_COPY.title}
        description={UNDER_AGE_DIALOG_COPY.description[mode]}
        actionLabel={UNDER_AGE_DIALOG_COPY.actionLabel}
        onAction={() => void deleteAndLeave()}
        cancelLabel={UNDER_AGE_DIALOG_COPY.cancelLabel}
        onCancel={closeDialog}
        initialFocus="cancel"
        cancelTone="action"
      />
    ) : dialog === "decline" ? (
      // 공용 팝업은 2버튼이 최대라 "취소"를 따로 두지 않는다(결정 필요). "로그아웃"이 덜 파괴적인 쪽이라 초기 포커스를 둔다.
      <Modal
        icon="warning"
        title={DECLINE_DIALOG_COPY.title}
        description={DECLINE_DIALOG_COPY.description}
        actionLabel={DECLINE_DIALOG_COPY.actionLabel}
        onAction={() => void deleteAndLeave()}
        cancelLabel={DECLINE_DIALOG_COPY.cancelLabel}
        onCancel={() => {
          if (!isBusy) void signOut();
        }}
        initialFocus="cancel"
        cancelTone="action"
      />
    ) : null;

  return (
    <ModalScope overlay={overlay}>
      <CenteredScreen>
        <Logo size="small" />

        <PanelCard variant="form" className={FLOW_CARD}>
          <ScreenTitle title={copy.title} description={copy.description} headingRef={headingRef} />

          {mode === "reconsent" ? (
            <>
              <NoticeBox>
                {LEGAL_REVISION_SUMMARY_LINES.map((line) => (
                  <p key={line}>{line}</p>
                ))}
              </NoticeBox>
              <div>
                {RECONSENT_COMPARE_LINKS.map((link) => (
                  <MenuRow key={link.href} label={link.label} href={link.href} />
                ))}
              </div>
            </>
          ) : null}

          <ConsentChecklist
            value={consent}
            onChange={updateConsent}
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
              ref={declineButtonRef}
              type="button"
              className={SECONDARY_LINK_STYLE}
              disabled={isBusy}
              onClick={handleDecline}
            >
              {copy.declineLabel}
            </button>
          </div>
        </PanelCard>
      </CenteredScreen>
    </ModalScope>
  );
}
