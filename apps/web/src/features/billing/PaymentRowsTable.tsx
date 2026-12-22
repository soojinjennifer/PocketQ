import { TABLE_EMPTY_TEXT } from "../../shared/ui/history-table/historyTableStyles";
import { PaymentTable, type PaymentTableRow } from "../../shared/ui/payment-table/PaymentTable";
import { PAYMENTS_EMPTY_MESSAGE } from "./paymentRows";

interface PaymentRowsTableProps {
  rows: readonly PaymentTableRow[];
  caption?: string;
  focusRowId?: string | null;
}

/** 결제 내역 표 또는 빈 상태 한 줄(DN-11) — 구독 결제 결제내역 카드(8A)·결제 내역·청구서(BILL-11) 공통. */
export function PaymentRowsTable({ rows, caption, focusRowId = null }: PaymentRowsTableProps) {
  if (rows.length === 0) {
    return <p className={TABLE_EMPTY_TEXT}>{PAYMENTS_EMPTY_MESSAGE}</p>;
  }
  return <PaymentTable rows={rows} focusRowId={focusRowId} {...(caption ? { caption } : {})} />;
}
