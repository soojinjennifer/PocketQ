import type { CreditHistoryItem } from "shared-types";
import { fetchCreditHistory } from "../../../shared/api/billingCredits";
import { useCursorHistory } from "../useCursorHistory";

const FALLBACK = "크레딧 사용 내역을 불러오지 못했어요.";

/** 크레딧 사용 내역(11B) — `GET /api/billing/credits/history`. 페이지 나누기는 결제 내역과 같은 `useCursorHistory`. */
export function useCreditHistory() {
  return useCursorHistory<CreditHistoryItem>(fetchCreditHistory, FALLBACK);
}
