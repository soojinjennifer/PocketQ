import { useCallback, useState } from "react";
import type { CreditCheckoutPreviewOpen } from "shared-types";
import { CARD_STACK } from "../../../shared/ui/page-shell/layoutStyles";
import { CreditCheckoutCard } from "./CreditCheckoutCard";
import { EMPTY_CREDIT_CONSENT } from "./creditConsent";
import { CreditPackPicker } from "./CreditPackPicker";
import { useStartCreditCheckout } from "./useStartCreditCheckout";

interface CreditChargeFormProps {
  preview: CreditCheckoutPreviewOpen;
  returnTo: string;
  /** 미리보기 다시 불러오기(조건 변경·단계 변경 오류 뒤). */
  onReload: () => void;
}

/**
 * 12B 본문 두 카드(충전권 선택 → 결제 전 확인)와 그 상태(고른 충전권·동의). 충전권을 바꿔도 체크는 유지한다(임시, 결정 필요).
 * 조건이 바뀌면(409·금액 불일치) 동의만 풀고 충전권은 새 미리보기에 같은 충전권이 있으면 유지한다(D-W5).
 */
export function CreditChargeForm({ preview, returnTo, onReload }: CreditChargeFormProps) {
  const [packId, setPackId] = useState<string | null>(null);
  const [consent, setConsent] = useState(EMPTY_CREDIT_CONSENT);
  const onConditionsChanged = useCallback(() => {
    setConsent(EMPTY_CREDIT_CONSENT);
    onReload();
  }, [onReload]);
  const { status, error, start } = useStartCreditCheckout({ onStepChanged: onReload, onConditionsChanged });
  const pack = preview.packs.find((candidate) => candidate.id === packId) ?? null;
  const busy = status === "starting";

  return (
    <div className={CARD_STACK}>
      <CreditPackPicker preview={preview} value={pack?.id ?? null} onChange={setPackId} disabled={busy} />
      <CreditCheckoutCard
        preview={preview}
        pack={pack}
        consent={consent}
        onConsentChange={setConsent}
        busy={busy}
        error={error}
        onSubmit={() => {
          if (pack) void start({ preview, pack, returnTo });
        }}
      />
    </div>
  );
}
