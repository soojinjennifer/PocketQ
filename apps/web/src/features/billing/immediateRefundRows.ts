import type { BasicRefundBasis, BillingRefundQuoteResponse, CancelImmediateResponse } from "shared-types";
import { formatMonthDay, formatWon } from "../../shared/lib/format/billingFormat";
import type { InfoRowItem } from "../../shared/ui/info-row/InfoRows";

/**
 * 즉시 해지·환불 견적·결과 표시(정책 2026-12 §2.1, 약관 v1.2 제6조의7). 금액·날짜는 서버 값 그대로 — 화면은 계산하지 않는다(형식만 바꾼다).
 * Figma 프레임 없음(결정 필요) — 문구는 약관 조항 표현을 따른다.
 */

export const BASIS_LABEL: Record<BasicRefundBasis, string> = {
  full_unused: "결제 후 7일 안 미사용 — 전액 환불",
  prorated: "남은 이용 기간만큼 환불",
};

function cardLabel(card: BillingRefundQuoteResponse["card"]): string {
  const parts = [card?.company, card?.numberMasked].filter((part): part is string => typeof part === "string" && part !== "");
  return parts.length > 0 ? `결제한 카드 승인 취소 (${parts.join(" ")})` : "결제한 카드 승인 취소";
}

export function immediateRefundRows(quote: BillingRefundQuoteResponse): InfoRowItem[] {
  return [
    { label: "환불 예정 금액", value: `${formatWon(quote.amount)}원` },
    { label: "계산 근거", value: BASIS_LABEL[quote.basis], wrap: true },
    { label: "결제한 이용 기간", value: `${formatMonthDay(quote.periodLastDay)}까지` },
    { label: "Basic 이용 종료", value: "신청 즉시" },
    { label: "환불 방법", value: cardLabel(quote.card), wrap: true },
  ];
}

/** 결과 화면 — 서버가 접수 시각으로 확정한 금액(`result.amount`, 견적 금액이 아니다)과 근거. */
export function immediateRefundResultRows(result: CancelImmediateResponse): InfoRowItem[] {
  return [
    { label: "환불 금액", value: `${formatWon(result.amount)}원` },
    { label: "계산 근거", value: BASIS_LABEL[result.basis], wrap: true },
  ];
}

/** 견적 확인 화면 안내(약관 제6조의5 제2호·제6조의7). */
export const IMMEDIATE_REFUND_NOTICE: readonly string[] = [
  "신청하면 바로 Basic 이용이 끝나고 다음 결제도 멈춰요. 즉시 해지·환불은 취소할 수 없어요.",
  "환불 금액은 신청을 접수한 때를 기준으로 정해지고, 처리가 늦어져도 줄어들지 않아요. 중도해지 수수료는 없어요.",
];
