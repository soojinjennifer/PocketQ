import { kstParts } from "./kstTime";

/**
 * 토스 구독의 결제 기준일·이용 기간 계산(L1_BILLING §5.2) — 순수 함수, TZ 무관(KST 고정 +9h).
 *
 * ```
 * anchor_day      = 첫 결제일(KST)의 day
 * 결제일 D'        = 다음 달의 min(anchor_day, 그 달 말일)            (KST 날짜)
 * period_end      = (D' + 1일) 00:00 KST                          = 결제일 D'이 끝나는 시각
 * next_billing_at = period_end − 1일 = D' 00:00 KST
 * 첫 이용 기간     = [첫 결제 시각, period_end)
 * ```
 * 예: 1/15 14:00 → 결제일 2/15, period_end 2/16 00:00 / 1/31 → 2/28(윤년 2/29), period_end 3/1 00:00 / 3/30 → 4/30.
 */

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface KstDate {
  year: number;
  /** 1~12 */
  month: number;
  day: number;
}

export interface FirstPeriod {
  anchorDay: number;
  /** 다음 결제일(KST 날짜). 화면의 "다음 결제일"이자 해지 시 "M월 D일까지 이용 가능"의 날짜다. */
  nextBillingDate: KstDate;
  /** 이용 기간 끝(반열린 구간, = 다음 결제일 다음 날 00:00 KST). */
  periodEnd: Date;
  /** 정기 결제 대상이 되는 시각 = periodEnd − 1일 = 다음 결제일 00:00 KST. */
  nextBillingAt: Date;
}

/** 그 달의 말일(month 1~12). */
export function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** KST 날짜의 00:00 KST 시각. */
export function kstMidnight(date: KstDate): Date {
  return new Date(Date.UTC(date.year, date.month - 1, date.day) - KST_OFFSET_MS);
}

/** 기준일 anchorDay로 (year, month)의 결제일. 날짜가 없는 달은 말일. */
export function billingDateInMonth(year: number, month: number, anchorDay: number): KstDate {
  return { year, month, day: Math.min(anchorDay, lastDayOfMonth(year, month)) };
}

/** 첫 결제 시각으로 결제 기준일·다음 결제일·첫 이용 기간 끝을 계산한다. */
export function computeFirstPeriod(paidAt: Date): FirstPeriod {
  const p = kstParts(paidAt);
  const anchorDay = p.day;
  const nextMonth = p.month === 12 ? { year: p.year + 1, month: 1 } : { year: p.year, month: p.month + 1 };
  const nextBillingDate = billingDateInMonth(nextMonth.year, nextMonth.month, anchorDay);
  const nextBillingAt = kstMidnight(nextBillingDate);
  const periodEnd = new Date(nextBillingAt.getTime() + DAY_MS);
  return { anchorDay, nextBillingDate, periodEnd, nextBillingAt };
}

/** "YYYY-MM-DD". */
export function formatKstDate(date: KstDate): string {
  return `${String(date.year).padStart(4, "0")}-${String(date.month).padStart(2, "0")}-${String(date.day).padStart(2, "0")}`;
}

/** 이용 기간 끝(periodEnd)에서 결제일(= periodEnd − 1ms의 KST 날짜)을 구한다. */
export function billingDateForPeriodEnd(periodEnd: Date): KstDate {
  const p = kstParts(new Date(periodEnd.getTime() - 1));
  return { year: p.year, month: p.month, day: p.day };
}
