import type { PaymentItem } from "shared-types";
import { fetchPaymentHistory } from "../../shared/api/billingManage";
import { useCursorHistory, type CursorHistoryState } from "./useCursorHistory";

export type PaymentHistoryState = CursorHistoryState<PaymentItem>;

const FALLBACK = "결제 내역을 불러오지 못했어요.";

/** 결제 내역·청구서(BILL-11) — `GET /api/billing/payments`. 페이지 나누기는 `useCursorHistory`. */
export function usePaymentHistory() {
  return useCursorHistory<PaymentItem>(fetchPaymentHistory, FALLBACK);
}
