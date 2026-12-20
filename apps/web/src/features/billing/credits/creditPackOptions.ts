import type { CreditCheckoutPack } from "shared-types";
import type { ChoiceOption } from "../../../shared/ui/choice-group/ChoiceGroup";
import { formatWon } from "../../../shared/lib/format/billingFormat";

/**
 * 충전권 → Grade Card 선택지(Figma BILL-12B `602:3111`~`602:3113`). 숫자는 모두 서버 값(`problems`·`amount`·`credits`·`bonusCredits`)
 * 그대로이고 글자 모양만 바꾼다. 보너스가 없으면 설명 한 줄("10,000원 · 100크레딧"), 있으면 두 줄("30,000원 ·" /
 * "300크레딧 + 보너스 20크레딧").
 */
export function creditPackOptions(packs: readonly CreditCheckoutPack[]): ChoiceOption<string>[] {
  return packs.map((pack) => ({
    value: pack.id,
    title: `${formatWon(pack.problems)}문제`,
    description:
      pack.bonusCredits > 0
        ? [`${formatWon(pack.amount)}원 ·`, `${formatWon(pack.credits)}크레딧 + 보너스 ${formatWon(pack.bonusCredits)}크레딧`]
        : `${formatWon(pack.amount)}원 · ${formatWon(pack.credits)}크레딧`,
  }));
}
