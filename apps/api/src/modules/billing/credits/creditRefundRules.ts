import type { CreditRefundKind, CreditRefundNotAllowedReason, CreditRefundQuoteResponse } from "shared-types";
import type { CreditOrderLots, CreditOrderRecord } from "../../../infrastructure/persistence/creditOrderRepository";
import { kstDayNumber } from "../kstTime";

/**
 * 선불 충전 환불 견적(순수 함수, L1 §6B.7·약관 v1.2 제6조의7 크레딧 항·POLICY §2.2, D-5 "서버가 계산하고 관리자가 확인").
 *
 * - withdrawal_7d: 충전일(paid_at의 KST 날짜) **다음 날부터 세어 7일째 23:59:59 KST까지**(초일 불산입) 신청했고, 그 주문의 유상·보너스가
 *   하나도 줄지 않았을 때만. 환불액 = 주문 금액(미환불분), 회수 = 그 주문 lot 전부.
 * - paid_balance: 환불액 = 그 주문의 남은 유상 크레딧 × 1크레딧 단가(실제 결제 금액 기준 = 주문 금액 ÷ 유상 크레딧), 주문의 미환불 금액 이하.
 *   회수 = 남은 유상 전부 + **그 주문의** 남은 보너스. 다른 주문 보너스·이미 쓴 보너스는 계산에 넣지 않는다. 수수료 0.
 * - paid_balance는 결제일부터 1년 안에 신청한 경우만(`creditExpiryAt`, 지나면 credits_expired). withdrawal_7d는 7일이라 해당 없음.
 * - claim: 환불액은 관리자가 정한다(null). 기간 제한 없음 — 법령상 환급 등 관리자 판단용. reclaim은 관리자가 정할 수 있는 최대치(그 주문 lot 남은 양).
 * 막힘 공통: 진행 중 환불(refund_in_progress), 그 주문 lot의 차감 예약(hold_active), 환불할 수 없는 주문 상태(order_not_refundable).
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** 청약철회 기한(포함): 충전일(KST) + 7일의 23:59:59.999 KST. 비교는 `requestedAt <= deadline`. */
export function withdrawalDeadline(paidAt: Date): Date {
  const day = kstDayNumber(paidAt) + 8;
  return new Date(day * DAY_MS - KST_OFFSET_MS - 1);
}

/** ISO(+09:00, 초 단위). 응답 표기용 — 7일째 23:59:59. */
export function formatKstIso(date: Date): string {
  const shifted = new Date(date.getTime() + KST_OFFSET_MS);
  return `${shifted.toISOString().slice(0, 19)}+09:00`;
}

/**
 * 충전 크레딧의 이용·환불 기간 끝(제외): 결제 승인 시각 + 1년(2026-12-21 오너 결정, 토스 포인트 충전 업종 조건).
 * SQL `paid_at + interval '1 year'`(UTC 세션)과 같게 UTC 달력으로 1년을 더한다. 이 시각부터 그 주문의 남은 크레딧은 소멸한다.
 */
export function creditExpiryAt(paidAt: Date): Date {
  const end = new Date(paidAt.getTime());
  end.setUTCFullYear(end.getUTCFullYear() + 1);
  return end;
}

/** 1크레딧 단가(원): 실제 결제 금액 기준(주문 금액 ÷ 유상 크레딧, 원 미만 버림). 충전권 기본값은 100원. */
export function wonPerPaidCredit(order: Pick<CreditOrderRecord, "amount" | "paidCredits">): number {
  return order.paidCredits > 0 ? Math.floor(order.amount / order.paidCredits) : 0;
}

export interface CreditRefundQuoteInput {
  order: CreditOrderRecord;
  lots: CreditOrderLots;
  kind: CreditRefundKind;
  requestedAt: Date;
  /** 같은 주문의 requested·unknown 환불이 있는지. */
  refundInProgress: boolean;
}

export interface CreditRefundQuote {
  allowed: boolean;
  reason: CreditRefundNotAllowedReason | null;
  /** withdrawal_7d·paid_balance의 서버 계산 금액. claim은 null. 막혔으면 0. */
  amount: number | null;
  reclaimPaid: number;
  reclaimBonus: number;
  wonPerCredit: number;
  deadline: Date | null;
}

export function quoteCreditRefund({ order, lots, kind, requestedAt, refundInProgress }: CreditRefundQuoteInput): CreditRefundQuote {
  const wonPerCredit = wonPerPaidCredit(order);
  const deadline = order.paidAt ? withdrawalDeadline(order.paidAt) : null;
  const unrefunded = order.amount - order.refundedAmount;
  const blocked = (reason: CreditRefundNotAllowedReason): CreditRefundQuote => ({
    allowed: false,
    reason,
    amount: kind === "claim" ? null : 0,
    reclaimPaid: 0,
    reclaimBonus: 0,
    wonPerCredit,
    deadline,
  });
  if ((order.status !== "paid" && order.status !== "partial_canceled") || !order.paidAt || !order.paymentKey || unrefunded <= 0) {
    return blocked("order_not_refundable");
  }
  if (refundInProgress) return blocked("refund_in_progress");
  if (lots.holdActive) return blocked("hold_active");

  if (kind === "withdrawal_7d") {
    if (!deadline || requestedAt.getTime() > deadline.getTime()) return blocked("withdrawal_period_over");
    const untouched =
      order.refundedAmount === 0 && lots.paidRemaining === lots.paidOriginal && lots.bonusRemaining === lots.bonusOriginal && lots.paidOriginal > 0;
    if (!untouched) return blocked("credits_used");
    return { allowed: true, reason: null, amount: unrefunded, reclaimPaid: lots.paidRemaining, reclaimBonus: lots.bonusRemaining, wonPerCredit, deadline };
  }
  if (kind === "paid_balance") {
    if (requestedAt.getTime() >= creditExpiryAt(order.paidAt).getTime()) return blocked("credits_expired");
    if (lots.paidRemaining <= 0) return blocked("no_paid_balance");
    const amount = Math.min(lots.paidRemaining * wonPerCredit, unrefunded);
    if (amount <= 0) return blocked("no_paid_balance");
    return { allowed: true, reason: null, amount, reclaimPaid: lots.paidRemaining, reclaimBonus: lots.bonusRemaining, wonPerCredit, deadline };
  }
  // claim: 관리자가 금액·회수 수량을 정한다. 최대치만 보여 준다.
  return { allowed: true, reason: null, amount: null, reclaimPaid: lots.paidRemaining, reclaimBonus: lots.bonusRemaining, wonPerCredit, deadline };
}

export function toQuoteResponse(order: CreditOrderRecord, lots: CreditOrderLots, kind: CreditRefundKind, requestedAt: Date, quote: CreditRefundQuote): CreditRefundQuoteResponse {
  return {
    orderId: order.orderId,
    kind,
    allowed: quote.allowed,
    reason: quote.reason,
    amount: quote.amount,
    basis: {
      orderAmount: order.amount,
      refundedAmount: order.refundedAmount,
      remainingPaidCredits: lots.paidRemaining,
      remainingBonusCredits: lots.bonusRemaining,
      wonPerCredit: quote.wonPerCredit,
      withdrawalDeadline: quote.deadline ? formatKstIso(quote.deadline) : "",
      requestedAt: requestedAt.toISOString(),
    },
    reclaim: { paidCredits: quote.reclaimPaid, bonusCredits: quote.reclaimBonus },
    fee: 0,
  };
}
