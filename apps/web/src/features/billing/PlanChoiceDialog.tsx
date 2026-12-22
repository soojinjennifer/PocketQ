import { PanelDialog } from "../../shared/ui/panel-dialog/PanelDialog";
import { PlanChoiceCard, PlanChoiceGroup } from "../../shared/ui/plan-choice/PlanChoiceCard";
import {
  BASIC_START_LABEL,
  CREDIT_CHARGE_LABEL,
  PLAN_CHOICE_TITLE,
  basicPlanCopy,
  creditPlanCopy,
} from "./credits/creditPaywallCopy";
import type { BasicOffer, CreditOffer } from "./derivePaywallView";

interface PlanChoiceDialogProps {
  /** Basic 결제가 열려 있을 때만. null이면 크레딧 카드 한 장(12A-b, 가운데 정렬). */
  basic: BasicOffer | null;
  credit: CreditOffer;
  onStartBasic: () => void;
  onCharge: () => void;
  /** X·Escape. */
  onDismiss: () => void;
}

/**
 * 요금제 선택 팝업(Figma BILL-12A `617:1773`, Basic 닫힘 12A-b `617:1795`). `PanelDialog` 머리 행 + Plan Choice 카드 묶음.
 * Basic 카드가 먼저(DOM 순서 = 읽기 순서), 좁은 폭에서는 한 열로 쌓인다(`PlanChoiceGroup`).
 */
export function PlanChoiceDialog({ basic, credit, onStartBasic, onCharge, onDismiss }: PlanChoiceDialogProps) {
  const creditCopy = creditPlanCopy(credit);
  return (
    <PanelDialog title={PLAN_CHOICE_TITLE} onClose={onDismiss}>
      <PlanChoiceGroup>
        {basic ? <PlanChoiceCard {...basicPlanCopy(basic.plan)} actionLabel={BASIC_START_LABEL} onAction={onStartBasic} /> : null}
        <PlanChoiceCard
          {...creditCopy}
          actionLabel={CREDIT_CHARGE_LABEL}
          onAction={onCharge}
          align={basic ? "start" : "center"}
        />
      </PlanChoiceGroup>
    </PanelDialog>
  );
}
