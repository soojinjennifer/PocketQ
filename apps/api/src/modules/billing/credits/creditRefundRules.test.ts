import { describe, expect, it } from "vitest";
import type { CreditOrderLots, CreditOrderRecord } from "../../../infrastructure/persistence/creditOrderRepository";
import { kst } from "../../../test-support/billingFixtures";
import { creditExpiryAt, formatKstIso, quoteCreditRefund, withdrawalDeadline, wonPerPaidCredit } from "./creditRefundRules";

const PAID_AT = kst("2027-01-10T23:30"); // KST 1월 10일 밤 결제

function order(patch: Partial<CreditOrderRecord> = {}): CreditOrderRecord {
  return {
    id: "o1",
    orderId: `cr_${"0".repeat(32)}`,
    tossMode: "test",
    userId: "u1",
    packId: "credit_30000",
    amount: 30000,
    paidCredits: 300,
    bonusCredits: 20,
    pricingVersion: "cpp10-wpc100",
    status: "paid",
    paymentKey: "pk",
    idempotencyKey: "cf_x",
    refundedAmount: 0,
    failureCode: null,
    failureMessage: null,
    confirmStartedAt: PAID_AT,
    paidAt: PAID_AT,
    grantedAt: PAID_AT,
    guardianConsentId: null,
    createdAt: PAID_AT,
    updatedAt: PAID_AT,
    ...patch,
  };
}

const FULL: CreditOrderLots = { paidOriginal: 300, paidRemaining: 300, bonusOriginal: 20, bonusRemaining: 20, holdActive: false };

describe("withdrawalDeadline(초일 불산입, 7일째 23:59:59 KST)", () => {
  it("1월 10일 결제 → 1월 17일 23:59:59.999 KST", () => {
    expect(withdrawalDeadline(PAID_AT).getTime()).toBe(kst("2027-01-18T00:00").getTime() - 1);
    expect(formatKstIso(withdrawalDeadline(PAID_AT))).toBe("2027-01-17T23:59:59+09:00");
  });

  it("KST 자정 직후 결제도 그날이 1일째가 아니다(다음 날부터 센다)", () => {
    expect(formatKstIso(withdrawalDeadline(kst("2027-01-10T00:00")))).toBe("2027-01-17T23:59:59+09:00");
  });

  it("경계: 23:59:59는 가능, 다음 날 00:00:00은 불가", () => {
    const at = (iso: string) => quoteCreditRefund({ order: order(), lots: FULL, kind: "withdrawal_7d", requestedAt: new Date(iso), refundInProgress: false });
    expect(at("2027-01-17T23:59:59+09:00")).toMatchObject({ allowed: true, amount: 30000, reclaimPaid: 300, reclaimBonus: 20 });
    expect(at("2027-01-18T00:00:00+09:00")).toMatchObject({ allowed: false, reason: "withdrawal_period_over", amount: 0 });
  });
});

describe("quoteCreditRefund", () => {
  const now = kst("2027-01-12T10:00");
  const quote = (o: CreditOrderRecord, lots: CreditOrderLots, kind: "withdrawal_7d" | "paid_balance" | "claim", refundInProgress = false) =>
    quoteCreditRefund({ order: o, lots, kind, requestedAt: now, refundInProgress });

  it("withdrawal_7d: 보너스 하나라도 쓰면 credits_used", () => {
    expect(quote(order(), { ...FULL, bonusRemaining: 19 }, "withdrawal_7d")).toMatchObject({ allowed: false, reason: "credits_used" });
  });

  it("paid_balance: 남은 유상 × 실제 단가(주문 금액 ÷ 유상), 회수 = 남은 유상 + 그 주문 보너스, 미환불 금액 이하", () => {
    expect(quote(order(), { ...FULL, paidRemaining: 123, bonusRemaining: 0 }, "paid_balance")).toMatchObject({ allowed: true, amount: 12300, reclaimPaid: 123, reclaimBonus: 0, wonPerCredit: 100 });
    expect(quote(order({ refundedAmount: 29000, status: "partial_canceled" }), { ...FULL, paidRemaining: 300 }, "paid_balance")).toMatchObject({ allowed: true, amount: 1000 });
    expect(quote(order(), { ...FULL, paidRemaining: 0 }, "paid_balance")).toMatchObject({ allowed: false, reason: "no_paid_balance" });
  });

  it("단가는 원 미만 버림", () => {
    expect(wonPerPaidCredit({ amount: 10000, paidCredits: 3 })).toBe(3333);
  });

  it("claim: amount null, 최대 회수량", () => {
    expect(quote(order(), FULL, "claim")).toMatchObject({ allowed: true, amount: null, reclaimPaid: 300, reclaimBonus: 20 });
  });

  it("공통 막힘: 지급 안 된 주문·전액 환불됨 → order_not_refundable, 진행 중 환불, 차감 예약", () => {
    expect(quote(order({ status: "pending", paidAt: null }), FULL, "claim").reason).toBe("order_not_refundable");
    expect(quote(order({ status: "canceled", refundedAmount: 30000 }), FULL, "claim").reason).toBe("order_not_refundable");
    expect(quote(order(), FULL, "paid_balance", true).reason).toBe("refund_in_progress");
    expect(quote(order(), { ...FULL, holdActive: true }, "withdrawal_7d").reason).toBe("hold_active");
  });
});

describe("이용·환불 기간 1년(2026-12-21 오너 결정, 토스 포인트 충전 업종 조건)", () => {
  it("creditExpiryAt = 결제 승인 시각 + 1년(UTC 달력)", () => {
    expect(creditExpiryAt(PAID_AT).toISOString()).toBe("2028-01-10T14:30:00.000Z");
  });

  it("paid_balance: 1년 직전까지 허용, 1년이 되는 시각부터 credits_expired. claim은 기간 제한 없음", () => {
    const at = (requestedAt: Date, kind: "paid_balance" | "claim") =>
      quoteCreditRefund({ order: order(), lots: { ...FULL, paidRemaining: 100 }, kind, requestedAt, refundInProgress: false });
    const end = creditExpiryAt(PAID_AT);
    expect(at(new Date(end.getTime() - 1), "paid_balance")).toMatchObject({ allowed: true, amount: 10000 });
    expect(at(end, "paid_balance")).toMatchObject({ allowed: false, reason: "credits_expired", amount: 0 });
    expect(at(new Date(end.getTime() + 86_400_000), "claim").allowed).toBe(true);
  });
});
