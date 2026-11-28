import type { PaymentItem } from "shared-types";
import {
  formatDotDate,
  formatPeriod,
  formatWon,
} from "../../shared/lib/format/billingFormat";
import type { PaymentTableRow } from "../../shared/ui/payment-table/PaymentTable";

/**
 * 서버 결제 항목 → `PaymentTable` 표시 행(Figma `491:341`). 날짜는 서버 KST 날짜(`paidDate`·`periodStartDate`·`periodLastDay`)의
 * 형식만 바꾸고, 상태는 서버 문구(`statusLabel`)를 그대로 쓴다(DN-6 글자만). 금액을 모르면(Apple) "-", 영수증이 없으면 표가 "-"를 그린다(DN-10).
 */
export function toPaymentTableRow(item: PaymentItem): PaymentTableRow {
  return {
    id: item.id,
    paidDate: formatDotDate(item.paidDate),
    period: formatPeriod(item.periodStartDate, item.periodLastDay),
    amount: item.amount === null ? "-" : `${formatWon(item.amount)}원`,
    status: item.statusLabel,
    ...(item.receiptUrl ? { receiptUrl: item.receiptUrl } : {}),
  };
}

export function toPaymentTableRows(items: readonly PaymentItem[]): PaymentTableRow[] {
  return items.map(toPaymentTableRow);
}

/** 결제 내역 빈 상태 문구(DN-11). */
export const PAYMENTS_EMPTY_MESSAGE = "결제 내역이 없어요";

/** Apple 결제 영수증 안내(BILL-8D Footnote). */
export const APPLE_RECEIPT_FOOTNOTE = "영수증은 Apple 구매 내역에서 확인할 수 있어요.";
