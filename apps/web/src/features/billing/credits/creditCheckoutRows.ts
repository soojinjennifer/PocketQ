import type { CreditCheckoutPack, CreditCheckoutPreviewOpen, CreditPreviewBalance } from "shared-types";
import type { InfoRowItem } from "../../../shared/ui/info-row/InfoRows";
import { formatWon } from "../../../shared/lib/format/billingFormat";

/** 선택 전 금액 의존 값(임시 — 결정 필요, design 사전 검토 2026-12-20). */
export const CREDIT_VALUE_PLACEHOLDER = "-";

/** "3문제 · 30크레딧" — 문제 수·크레딧 모두 서버 값(D-W2: preview `balance.problems`). 설정 행 값과 12B 잔액 행이 같다. */
export function creditBalanceLabel(balance: Pick<CreditPreviewBalance, "balance" | "problems">): string {
  return `${formatWon(balance.problems)}문제 · ${formatWon(balance.balance)}크레딧`;
}

/** 카드 1 잔액 행(Figma BILL-12B "현재 잔액"). */
export function creditBalanceRows(balance: CreditPreviewBalance): InfoRowItem[] {
  return [{ label: "현재 잔액", value: creditBalanceLabel(balance) }];
}

/** "300크레딧 + 보너스 20크레딧" / "100크레딧" — 서버 값을 더하지 않고 그대로 나란히 쓴다. */
export function grantedCreditsLabel(credits: number, bonusCredits: number): string {
  return bonusCredits > 0
    ? `${formatWon(credits)}크레딧 + 보너스 ${formatWon(bonusCredits)}크레딧`
    : `${formatWon(credits)}크레딧`;
}

/** 카드 2 결제 확인 3행(오늘 결제금액 / 지급 크레딧 / 유효기간). 선택 전에는 금액 의존 값이 "-". */
export function creditCheckoutRows(pack: CreditCheckoutPack | null): InfoRowItem[] {
  return [
    { label: "오늘 결제금액", value: pack ? `${formatWon(pack.amount)}원` : CREDIT_VALUE_PLACEHOLDER },
    { label: "지급 크레딧", value: pack ? grantedCreditsLabel(pack.credits, pack.bonusCredits) : CREDIT_VALUE_PLACEHOLDER },
    { label: "유효기간", value: "충전일부터 1년" },
  ];
}

/**
 * 카드 1 힌트(Figma "1문제 = 10크레딧 = 1,000원 · 사진 인식은 무료예요."). 차감액·1크레딧 금액은 서버 설정값이고, 문제 1개 금액은
 * 두 서버 값의 곱을 글자로 옮긴 것이다(결정 필요 D-W7 — 서버가 문장·금액을 내려줄지).
 */
export function creditRateHint(preview: Pick<CreditCheckoutPreviewOpen, "creditsPerProblem" | "wonPerCredit">): string {
  const wonPerProblem = preview.creditsPerProblem * preview.wonPerCredit;
  return `1문제 = ${formatWon(preview.creditsPerProblem)}크레딧 = ${formatWon(wonPerProblem)}원 · 사진 인식은 무료예요.`;
}

/** 비활성 결제 버튼의 sr-only 사유(design 사전 검토 — 두 가지). */
export function creditConsentHint(packSelected: boolean, action: "결제" | "요청" = "결제"): string {
  return packSelected
    ? `두 항목에 모두 동의하면 ${action}할 수 있어요`
    : `충전권을 고르고 두 항목에 모두 동의하면 ${action}할 수 있어요`;
}
