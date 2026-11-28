import { billingDateForPeriodEnd, billingDateInMonth, formatKstDate, kstMidnight } from "./billingPeriod";

/**
 * 갱신·관리 화면용 순수 규칙(계획 §2.3·§3.1·§3.2-3, L1 §5.2) — DB·시계 없음, TZ 무관(KST 고정).
 *
 * 갱신 이용 기간 = [직전 period_end, 다음 period_end). 다음 period_end = (다음 결제일 D'' + 1일) 00:00 KST,
 * D'' = (직전 결제일 D의 다음 달)의 min(anchor_day, 말일). 직전 결제일 D = 직전 period_end − 1ms의 KST 날짜.
 * 예: anchor 31, period_end 3/1 00:00(D = 2/28) → D'' = 3/31 → 다음 period_end 4/1 00:00.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** 결제일 00:00(next_billing_at)부터 실제 청구까지의 지연(L1 §5.2 결제일 03:00 시도). */
export const RENEWAL_ATTEMPT_DELAY_MS = 3 * 60 * 60 * 1000;

/** 기간 시작(= 직전 period_end)과 기준일로 다음 기간 끝을 계산한다. */
export function nextPeriodEnd(periodStart: Date, anchorDay: number): Date {
  const previousBillingDate = billingDateForPeriodEnd(periodStart);
  const next =
    previousBillingDate.month === 12
      ? { year: previousBillingDate.year + 1, month: 1 }
      : { year: previousBillingDate.year, month: previousBillingDate.month + 1 };
  const billingDate = billingDateInMonth(next.year, next.month, anchorDay);
  return new Date(kstMidnight(billingDate).getTime() + DAY_MS);
}

/** 결제 대상 시각(next_billing_at)에서 청구 가능한지(03:00 이후, 기간 안). */
export function isRenewalDue(nextBillingAt: Date | null, currentPeriodEnd: Date | null, now: Date): boolean {
  if (!nextBillingAt || !currentPeriodEnd) return false;
  return nextBillingAt.getTime() + RENEWAL_ATTEMPT_DELAY_MS <= now.getTime() && now.getTime() < currentPeriodEnd.getTime();
}

/**
 * 갱신 주문 orderId: `pq_n_<구독 uuid hex 32자>_<기간 시작 KST YYYYMMDD>` = 46자(토스 6~64자 규칙, tokens.isValidOrderId; 계획 §3.2-3의 "50자"는 계산 착오).
 * 기간 시작은 KST 자정(period_end)이므로 그 날짜를 쓴다. 결정적이라 같은 기간 주문은 같은 orderId·Idempotency-Key가 된다(2차 방어).
 * 같은 기간의 실패 주문이 이미 이 값을 썼으면 DB(claim RPC)가 `_<순번>`을 붙인다(최대 64자 안).
 */
export function renewalOrderId(subscriptionId: string, periodStart: Date): string {
  const hex = subscriptionId.replace(/-/g, "").toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) throw new Error("[renewalRules] 구독 id 형식이 올바르지 않습니다.");
  const date = formatKstDate(billingDateForPeriodEnd(new Date(periodStart.getTime() + 1))).replace(/-/g, "");
  return `pq_n_${hex}_${date}`;
}

/** 반열린 구간 끝(period_end)의 마지막 이용일(포함, KST "YYYY-MM-DD", DN-3). */
export function lastDayOf(periodEnd: Date): string {
  return formatKstDate(billingDateForPeriodEnd(periodEnd));
}

/** 시각의 KST 날짜 "YYYY-MM-DD". */
export function kstDateOf(date: Date): string {
  return formatKstDate(billingDateForPeriodEnd(new Date(date.getTime() + 1)));
}
