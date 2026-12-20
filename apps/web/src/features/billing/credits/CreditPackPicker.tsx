import { useId } from "react";
import type { CreditCheckoutPreviewOpen } from "shared-types";
import { PanelCard } from "../../../shared/ui/card/PanelCard";
import { ChoiceGroup } from "../../../shared/ui/choice-group/ChoiceGroup";
import { InfoRows } from "../../../shared/ui/info-row/InfoRows";
import { FOOTNOTE, HEADLINE } from "../../../shared/ui/page-shell/layoutStyles";
import { creditBalanceRows, creditRateHint } from "./creditCheckoutRows";
import { creditPackOptions } from "./creditPackOptions";

interface CreditPackPickerProps {
  preview: CreditCheckoutPreviewOpen;
  value: string | null;
  onChange: (packId: string) => void;
  disabled: boolean;
}

/**
 * 카드 1 "충전권 선택"(Figma BILL-12B `592:1036`) — 제목 `<h3>`(Headline) → 현재 잔액 행 → 충전권 Grade Card 세 장(미리 선택 없음, D-C2)
 * → 힌트(Footnote, 라디오 그룹 설명). 값은 모두 서버 값.
 */
export function CreditPackPicker({ preview, value, onChange, disabled }: CreditPackPickerProps) {
  const titleId = useId();
  const hintId = useId();
  return (
    <PanelCard variant="form" as="section" aria-labelledby={titleId}>
      <h3 id={titleId} className={HEADLINE}>
        충전권 선택
      </h3>
      <InfoRows rows={creditBalanceRows(preview.balance)} />
      <ChoiceGroup
        variant="card"
        labelledBy={titleId}
        describedBy={hintId}
        options={creditPackOptions(preview.packs)}
        value={value}
        onChange={onChange}
        disabled={disabled}
      />
      <p id={hintId} className={FOOTNOTE}>
        {creditRateHint(preview)}
      </p>
    </PanelCard>
  );
}
