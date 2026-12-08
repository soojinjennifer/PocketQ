import { useId, useState } from "react";
import type { CheckoutPreviewOpen } from "shared-types";
import { Button } from "../../shared/ui/button/Button";
import { PanelCard } from "../../shared/ui/card/PanelCard";
import { InfoRows } from "../../shared/ui/info-row/InfoRows";
import { InlineAlert } from "../../shared/ui/inline-alert/InlineAlert";
import { ScreenTitle } from "../../shared/ui/screen-title/ScreenTitle";
import { CheckoutConsentList } from "./CheckoutConsentList";
import { EMPTY_CHECKOUT_CONSENT, isCheckoutConsentComplete } from "./checkoutConsent";
import { CheckoutNoticeCard } from "./CheckoutNoticeCard";
import type { useRetryPayment } from "./useRetryPayment";
import { CENTERED_PILL, CHECKOUT_CARD } from "../../shared/ui/page-shell/layoutStyles";

interface RetryPaymentCardProps {
  preview: CheckoutPreviewOpen;
  retry: ReturnType<typeof useRetryPayment>;
  onUseNewCard: () => void;
}

/**
 * 등록한 카드로 결제 다시 시도(L1 §4.3) — 카드 요약·마지막 실패 사유, 필요하면 동의 두 개 다시 받기. "다른 카드 등록하기"는 구독 신청으로.
 * 구독 결제 틀(h1 "구독 결제" > h2 "구독 관리")의 오른쪽 칸에 놓이므로 카드 제목은 `<h3>`(Figma 프레임 없음 — checkout과 같은 틀).
 */
export function RetryPaymentCard({ preview, retry, onUseNewCard }: RetryPaymentCardProps) {
  const titleId = useId();
  const hintId = useId();
  const [consent, setConsent] = useState(EMPTY_CHECKOUT_CONSENT);
  const card = preview.retry?.card;
  const busy = retry.state.kind === "processing";
  const needsConsent = retry.consentRequired || preview.retry?.consentRequired === true;
  const ready = !needsConsent || isCheckoutConsentComplete(consent);
  const cardLabel = [card?.company, card?.numberMasked].filter(Boolean).join(" ");

  return (
    <PanelCard variant="form" as="section" aria-labelledby={titleId} className={CHECKOUT_CARD}>
      <ScreenTitle
        id={titleId}
        as="h3"
        title="결제를 다시 시도해 주세요"
        description={
          preview.retry?.lastFailureMessage ?? "카드 등록은 됐지만 첫 결제가 완료되지 않았어요."
        }
      />
      {cardLabel ? <InfoRows rows={[{ label: "등록한 카드", value: cardLabel }]} /> : null}
      <CheckoutNoticeCard preview={preview} />
      {needsConsent ? (
        <CheckoutConsentList
          value={consent}
          onChange={setConsent}
          disabled={busy}
          hintId={hintId}
        />
      ) : null}
      <InlineAlert message={retry.error} />
      <Button
        variant="primary"
        disabled={!ready || busy}
        aria-describedby={ready ? undefined : hintId}
        onClick={() => void retry.retry(needsConsent)}
      >
        {busy ? "결제를 확인하고 있어요" : "결제 다시 시도"}
      </Button>
      <Button variant="pill-glass" className={CENTERED_PILL} disabled={busy} onClick={onUseNewCard}>
        다른 카드 등록하기
      </Button>
    </PanelCard>
  );
}
