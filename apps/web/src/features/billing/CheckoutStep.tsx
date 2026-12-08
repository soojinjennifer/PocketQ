import { useId, useState } from "react";
import type { CheckoutPreviewOpen } from "shared-types";
import { Button } from "../../shared/ui/button/Button";
import { PanelCard } from "../../shared/ui/card/PanelCard";
import { InlineAlert } from "../../shared/ui/inline-alert/InlineAlert";
import { ScreenTitle } from "../../shared/ui/screen-title/ScreenTitle";
import { CheckoutConsentList } from "./CheckoutConsentList";
import { EMPTY_CHECKOUT_CONSENT, isCheckoutConsentComplete } from "./checkoutConsent";
import { CheckoutNoticeCard } from "./CheckoutNoticeCard";
import { useStartCheckout } from "./useStartCheckout";
import { CHECKOUT_CARD } from "../../shared/ui/page-shell/layoutStyles";

interface CheckoutStepProps {
  preview: CheckoutPreviewOpen;
  onStepChanged: () => void;
}

/**
 * 구독 신청 카드(Figma `504:968`/`504:1562` Subscribe Card `504:1366`) — 고지 + 동의 두 개 + "동의하고 카드 등록·결제하기".
 * 페이지 제목 "구독 결제"(`<h1>`)가 따로 있어 카드 제목 "Basic 구독 신청"은 Title 2 `<h3>`(C-4 — h2 "구독 관리" 아래, 현재 플랜 카드와 같은 단계).
 */
export function CheckoutStep({ preview, onStepChanged }: CheckoutStepProps) {
  const titleId = useId();
  const hintId = useId();
  const [consent, setConsent] = useState(EMPTY_CHECKOUT_CONSENT);
  const { status, error, start, reopen } = useStartCheckout(onStepChanged);
  const complete = isCheckoutConsentComplete(consent);
  const busy = status === "starting";

  return (
    <PanelCard variant="form" as="section" aria-labelledby={titleId} className={CHECKOUT_CARD}>
      <ScreenTitle id={titleId} as="h3" title={`${preview.plan.name} 구독 신청`} />
      <CheckoutNoticeCard preview={preview} />
      <CheckoutConsentList value={consent} onChange={setConsent} disabled={busy} hintId={hintId} />
      <InlineAlert message={error} />
      {status === "sdkFailed" ? (
        <Button variant="primary" onClick={() => void reopen()}>
          카드 등록창 열기
        </Button>
      ) : (
        <Button
          variant="primary"
          disabled={!complete || busy}
          aria-describedby={complete ? undefined : hintId}
          onClick={() => void start(preview.nextBillingDate)}
        >
          동의하고 카드 등록·결제하기
        </Button>
      )}
    </PanelCard>
  );
}
