import type { CreditHistoryItem } from "shared-types";
import { formatKstDotDateTime, formatWon } from "../../../shared/lib/format/billingFormat";
import type { CreditHistoryTableRow } from "../../../shared/ui/credit-history-table/CreditHistoryTable";

/** 서버 내역 항목 → 표 행. 증감은 부호를 붙인다(사용은 "−10", 충전은 "+320"). 문구(`label`)는 서버 값 그대로. */
export function toCreditHistoryRow(item: CreditHistoryItem): CreditHistoryTableRow {
  const sign = item.delta > 0 ? "+" : "−";
  return {
    id: item.id,
    occurredAt: formatKstDotDateTime(item.occurredAt),
    label: item.label,
    delta: `${sign}${formatWon(Math.abs(item.delta))}`,
    balanceAfter: formatWon(item.balanceAfter),
  };
}

export function toCreditHistoryRows(items: readonly CreditHistoryItem[]): CreditHistoryTableRow[] {
  return items.map(toCreditHistoryRow);
}

export const CREDIT_HISTORY_EMPTY_MESSAGE = "크레딧 내역이 없어요";
export const CREDIT_HISTORY_PATH = "/billing/credits/history";
