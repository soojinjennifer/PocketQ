import { useId } from "react";
import type { CreditCheckoutPack, CreditCheckoutPreviewOpen } from "shared-types";
import { Button } from "../../../shared/ui/button/Button";
import { PanelCard } from "../../../shared/ui/card/PanelCard";
import { InlineAlert } from "../../../shared/ui/inline-alert/InlineAlert";
import { ScreenTitle } from "../../../shared/ui/screen-title/ScreenTitle";
import { CreditCheckoutNotice } from "./CreditCheckoutNotice";
import { CreditConsentList } from "./CreditConsentList";
import { CREDIT_GUARDIAN_COPY } from "./creditGuardian";
import { creditConsentHint } from "./creditCheckoutRows";
import { isCreditConsentComplete, type CreditConsentState } from "./creditConsent";

interface CreditCheckoutCardProps {
  preview: CreditCheckoutPreviewOpen;
  /** 고른 충전권. null이면 선택 전 — 카드는 그대로 그리고 금액 의존 값은 "-", 버튼 비활성. */
  pack: CreditCheckoutPack | null;
  consent: CreditConsentState;
  onConsentChange: (next: CreditConsentState) => void;
  busy: boolean;
  error: string | null;
  /** 만 19세 미만이고 이 충전권의 보호자 동의가 없다 — 버튼이 결제 대신 동의 요청(L4-2)이 된다. */
  requestGuardian: boolean;
  onSubmit: () => void;
}

/**
 * 카드 2 "결제 전 확인"(Figma BILL-12B) — 제목 `<h3>`(Title 2) → 결제 확인·고지 → 동의 두 개 → 오류(InlineAlert) → "동의하고 결제하기".
 * 선택 전에도 항상 그려 화면이 뛰지 않게 한다(design 사전 검토). 비활성 버튼은 sr-only 사유를 `aria-describedby`로 잇는다.
 * 결제 시작 중에는 체크를 막는다(문서 링크는 열림). live region은 두지 않는다(오류는 InlineAlert `role="alert"`).
 */
export function CreditCheckoutCard({ preview, pack, consent, onConsentChange, busy, error, requestGuardian, onSubmit }: CreditCheckoutCardProps) {
  const titleId = useId();
  const hintId = useId();
  const ready = pack !== null && isCreditConsentComplete(consent);
  return (
    <PanelCard variant="form" as="section" aria-labelledby={titleId}>
      <ScreenTitle id={titleId} as="h3" title="결제 전 확인" />
      <CreditCheckoutNotice preview={preview} pack={pack} />
      <CreditConsentList
        value={consent}
        onChange={onConsentChange}
        disabled={busy}
        hintId={hintId}
        hintText={creditConsentHint(pack !== null, requestGuardian ? "요청" : "결제")}
      />
      <InlineAlert message={error} />
      <Button
        variant="primary"
        disabled={!ready || busy}
        aria-describedby={ready ? undefined : hintId}
        onClick={onSubmit}
      >
        {requestGuardian ? CREDIT_GUARDIAN_COPY.requestAction : CREDIT_GUARDIAN_COPY.payAction}
      </Button>
    </PanelCard>
  );
}
