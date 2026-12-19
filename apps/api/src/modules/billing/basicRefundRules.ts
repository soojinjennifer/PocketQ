import { kstDayNumber } from "./kstTime";

/**
 * Basic 즉시 중도해지 환불액 규칙(정책 2026-12 §2.1·§5, 약관 v1.2 제6조의7) — 순수 함수, TZ 무관(KST 고정 +9h).
 * **SQL 거울**: `supabase/migrations/20270203000000_basic_immediate_refund.sql`의 `billing_full_refund_deadline`·
 * `billing_basic_cycle_refund`와 같은 식이다. 확정 금액은 SQL RPC가 요청 시각으로 계산하고, 이 모듈은 견적(`GET /api/billing/refund-quote`)과
 * 테스트에 쓴다. 두 곳을 함께 바꾼다.
 *
 * - 회차 = 결제 완료 주문 1건의 [periodStart, periodEnd). 실제 시작·끝 시각을 쓴다(30일 고정 없음). 무료 연장은 주문 기간 밖이라 자동 제외.
 * - 7일 미사용 전액: 요청 시각 < 결제일(KST 날짜) + 8일 00:00 KST(= 결제일 다음 날부터 세어 7일째 24:00, 초일 불산입)
 *   이고 그 회차 첫 유료 이용 기록이 없으면 회차 결제액 전부.
 * - 그 밖: ceil(결제액 × 잔여초 ÷ 전체초). 잔여초 = floor((periodEnd − max(요청 시각, periodStart)) / 1초) ≥ 0, 전체초 = floor(전체 / 1초).
 * - 어느 쪽이든 회차 미환불액(결제액 − 이미 환불한 금액)을 넘지 않는다. 수수료 없음.
 */

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** 결제일 다음 날부터 세는 7일 + 결제일 자신 = 결제일 + 8일의 00:00(배타적 끝). */
const FULL_REFUND_DAYS_AFTER_PAYMENT_DATE = 8;

export type BasicRefundBasis = "full_unused" | "prorated";

export interface BasicRefundCycle {
  periodStart: Date;
  periodEnd: Date;
  /** 결제 승인 시각. 없으면 periodStart로 본다(SQL coalesce와 같다). */
  paidAt: Date | null;
  /** 회차 실결제금액(approved_amount, 없으면 amount). */
  paidAmount: number;
  /** 이미 환불한 금액(canceled_amount). */
  canceledAmount: number;
  /** 그 회차의 첫 유료 이용(Basic 권한 AI 결과 성공 제공) 시각. null이면 미사용. */
  firstPaidUseAt: Date | null;
}

export interface BasicCycleRefund {
  amount: number;
  basis: BasicRefundBasis;
  remainingSeconds: number;
  totalSeconds: number;
  fullRefundDeadline: Date;
  unrefunded: number;
}

/** 7일 미사용 전액 환불 기한(배타적 끝): 결제일(KST) + 8일 00:00 KST. */
export function fullRefundDeadline(paidAt: Date): Date {
  const day = kstDayNumber(paidAt) + FULL_REFUND_DAYS_AFTER_PAYMENT_DATE;
  return new Date(day * DAY_MS - KST_OFFSET_MS);
}

function floorSeconds(ms: number): number {
  return Math.floor(ms / 1000);
}

/** 회차 1건의 환불액. */
export function computeCycleRefund(cycle: BasicRefundCycle, requestedAt: Date): BasicCycleRefund {
  const totalSeconds = Math.max(floorSeconds(cycle.periodEnd.getTime() - cycle.periodStart.getTime()), 0);
  const from = Math.max(requestedAt.getTime(), cycle.periodStart.getTime());
  const remainingSeconds = Math.min(Math.max(floorSeconds(cycle.periodEnd.getTime() - from), 0), totalSeconds);
  const unrefunded = Math.max(cycle.paidAmount - cycle.canceledAmount, 0);
  const deadline = fullRefundDeadline(cycle.paidAt ?? cycle.periodStart);
  const fullUnused = requestedAt.getTime() < deadline.getTime() && cycle.firstPaidUseAt === null;
  const raw = fullUnused
    ? cycle.paidAmount
    : totalSeconds === 0
      ? 0
      : Math.floor((cycle.paidAmount * remainingSeconds + totalSeconds - 1) / totalSeconds);
  return {
    amount: Math.min(raw, unrefunded),
    basis: fullUnused ? "full_unused" : "prorated",
    remainingSeconds,
    totalSeconds,
    fullRefundDeadline: deadline,
    unrefunded,
  };
}

export interface BasicTerminationQuote {
  amount: number;
  /** 하나라도 비례 환불이면 prorated. 대상 회차가 없으면 null. */
  basis: BasicRefundBasis | null;
  remainingSeconds: number;
  /** 가장 늦게 끝나는 회차의 끝(이 시각까지 결제한 기간). 대상 회차가 없으면 null. */
  cycleEnd: Date | null;
  cycles: BasicCycleRefund[];
}

/**
 * 해지 접수 1건의 환불 합계. 요청 시각 이후 끝나는 회차를 모두 더한다(결제일 03:00 갱신 결제 뒤 같은 날 해지하면 지금 회차 잔여 +
 * 다음 회차 전액). SQL RPC `billing_user_terminate_and_refund`와 같은 대상·순서다.
 */
export function computeTerminationQuote(cycles: readonly BasicRefundCycle[], requestedAt: Date): BasicTerminationQuote {
  const open = cycles
    .filter((cycle) => cycle.periodEnd.getTime() > requestedAt.getTime())
    .sort((a, b) => a.periodStart.getTime() - b.periodStart.getTime());
  const computed = open.map((cycle) => computeCycleRefund(cycle, requestedAt));
  const cycleEnd = open.reduce<Date | null>((latest, cycle) => (latest === null || cycle.periodEnd > latest ? cycle.periodEnd : latest), null);
  return {
    amount: computed.reduce((sum, c) => sum + c.amount, 0),
    basis: computed.length === 0 ? null : computed.some((c) => c.basis === "prorated") ? "prorated" : "full_unused",
    remainingSeconds: computed.reduce((sum, c) => sum + c.remainingSeconds, 0),
    cycleEnd,
    cycles: computed,
  };
}

/** 견적 확인 뒤 허용하는 비례 환불 감소 시간(초) — 10분. */
export const QUOTE_DRIFT_TOLERANCE_SECONDS = 600;

/**
 * 사용자가 본 견적과 접수 시각 금액의 허용 차이(원). 비례 환불 회차마다 그 회차 10분어치 `ceil(결제액 × 600 / 회차 초)`를 더한다.
 * 전액(full_unused) 회차는 시간이 지나도 줄지 않아 0이다. 대상 회차가 없으면 0.
 */
export function quoteDriftTolerance(cycles: readonly BasicRefundCycle[], requestedAt: Date): number {
  return cycles
    .filter((cycle) => cycle.periodEnd.getTime() > requestedAt.getTime())
    .reduce((sum, cycle) => {
      const refund = computeCycleRefund(cycle, requestedAt);
      if (refund.basis !== "prorated" || refund.totalSeconds === 0) return sum;
      return sum + Math.ceil((cycle.paidAmount * QUOTE_DRIFT_TOLERANCE_SECONDS) / refund.totalSeconds);
    }, 0);
}
