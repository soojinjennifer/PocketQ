import { useId } from "react";
import { Button } from "../../shared/ui/button/Button";
import { InlineAlert } from "../../shared/ui/inline-alert/InlineAlert";
import { Modal } from "../../shared/ui/modal/Modal";
import { PanelDialog } from "../../shared/ui/panel-dialog/PanelDialog";
import { SCREEN_DESCRIPTION_STYLE } from "../../shared/ui/screen-title/ScreenTitle";
import { SECONDARY_LINK_STYLE } from "../../shared/ui/text-link/textLinkStyle";
import { ConsentChecklist } from "./ConsentChecklist";
import { REGISTER_UNDER_AGE_DIALOG_COPY, SIGNUP_PRE_CONSENT_COPY } from "./consentGateCopy";
import type { SignupPreConsent } from "./useSignupPreConsent";

/** 이메일 로그인·가입 화면(랜딩은 라우터가 없어 일반 링크). */
const LOGIN_HREF = "/login";

/**
 * 랜딩 "시작하기" 소셜 버튼 앞 사전 동의 대화상자(A안, 개정본 2026-12-30~). BILL-2 `PanelDialog` 560 틀(카드 max-h dvh + 내부 스크롤).
 * 내용: 설명 → 가입 동의 블록(게이트와 같은 `ConsentChecklist` plain) → 오류 → 누른 공급자의 주 버튼 1개 → "이미 계정이 있어요"(→ `/login`).
 * 주 버튼은 동의가 끝나야 활성(`aria-describedby` = 안내). 만 14세 미만을 고르면 대화상자 대신 안내 팝업(아직 계정이 없어 확인만)을 띄운다.
 * X·Escape로 닫는다 — 첫 초점은 X(위쪽, 화면 밖 버튼에 초점이 가지 않는다). 닫히면 `ModalScope`가 누른 소셜 버튼으로 초점을 돌려준다.
 * 결정 필요: Figma 프레임 없음(X-1).
 */
export function SignupPreConsentDialog({ preConsent }: { preConsent: SignupPreConsent }) {
  const hintId = useId();
  const descriptionId = useId();
  const copy = SIGNUP_PRE_CONSENT_COPY;
  const { provider } = preConsent;
  if (!provider) return null;

  if (preConsent.underAge) {
    return (
      <Modal
        icon="warning"
        title={REGISTER_UNDER_AGE_DIALOG_COPY.title}
        description={REGISTER_UNDER_AGE_DIALOG_COPY.description}
        actionLabel={REGISTER_UNDER_AGE_DIALOG_COPY.actionLabel}
        onAction={preConsent.dismissUnderAge}
      />
    );
  }

  const busy = preConsent.isStarting;
  return (
    <PanelDialog
      title={copy.title}
      describedBy={descriptionId}
      onClose={preConsent.close}
      closeDisabled={busy}
    >
      <p id={descriptionId} className={SCREEN_DESCRIPTION_STYLE}>
        {copy.description}
      </p>
      <ConsentChecklist
        value={preConsent.consent}
        onChange={preConsent.setConsent}
        policyVersion={preConsent.policyVersion}
        variant="plain"
        disabled={busy}
        hintId={hintId}
      />
      <InlineAlert message={preConsent.errorMessage} />
      <Button
        variant="primary"
        disabled={busy || !preConsent.isComplete}
        aria-busy={busy || undefined}
        aria-describedby={preConsent.isComplete ? undefined : hintId}
        onClick={() => void preConsent.submit()}
      >
        {provider === "kakao" ? copy.continueKakao : copy.continueGoogle}
      </Button>
      <div className="flex justify-center">
        <a href={LOGIN_HREF} className={SECONDARY_LINK_STYLE}>
          {copy.hasAccount}
        </a>
      </div>
    </PanelDialog>
  );
}
