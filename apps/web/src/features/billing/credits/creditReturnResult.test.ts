import type { CreditOrderStatusResponse } from "shared-types";
import { describe, expect, it } from "vitest";
import {
  abortNeedsOrderCheck,
  CREDIT_RESULT_COPY,
  fromCreditOrder,
  fromCreditResult,
  isOrderSettled,
  parseCreditFailQuery,
  parseCreditSuccessQuery,
} from "./creditReturnResult";

const ID = `cr_${"0123456789abcdef".repeat(2)}`;
const ORDER: CreditOrderStatusResponse = { orderId: ID, status: "paid", amount: 30000, credits: 300, bonusCredits: 20 };

describe("parseCreditSuccessQuery", () => {
  it("형식이 맞으면 confirm 본문", () => {
    expect(parseCreditSuccessQuery(new URLSearchParams(`paymentKey=pk&orderId=${ID}&amount=30000`))).toEqual({
      orderId: ID,
      paymentKey: "pk",
      amount: 30000,
    });
  });

  it.each([
    `paymentKey=pk&orderId=pq_${"0".repeat(32)}&amount=1`,
    `paymentKey=pk&orderId=${ID.toUpperCase()}&amount=1`,
    `paymentKey=pk&orderId=${ID}&amount=1.5`,
    `paymentKey=pk&orderId=${ID}&amount=-1`,
    `paymentKey=pk&orderId=${ID}`,
    `paymentKey=%20&orderId=${ID}&amount=1`,
    `orderId=${ID}&amount=1`,
  ])("%s → null", (query) => {
    expect(parseCreditSuccessQuery(new URLSearchParams(query))).toBeNull();
  });
});

describe("parseCreditFailQuery", () => {
  it("creditOrderId가 맞으면 abort 본문(토스 쿼리는 있을 때만)", () => {
    expect(parseCreditFailQuery(new URLSearchParams(`creditOrderId=${ID}&code=X&message=m&orderId=${ID}`))).toEqual({
      abort: { creditOrderId: ID, orderId: ID, code: "X", message: "m" },
      message: "m",
    });
    expect(parseCreditFailQuery(new URLSearchParams(`creditOrderId=${ID}`))).toEqual({ abort: { creditOrderId: ID }, message: null });
  });

  it("형식이 틀리면 abort 없음", () => {
    expect(parseCreditFailQuery(new URLSearchParams("creditOrderId=bad&message=m"))).toEqual({ abort: null, message: "m" });
  });
});

describe("결과 → 화면 상태", () => {
  it("confirm 결과", () => {
    expect(
      fromCreditResult({ outcome: "succeeded", order: { orderId: ID, amount: 1, credits: 1, bonusCredits: 0 }, balance: { balance: 1, paidBalance: 1, bonusBalance: 0 } }),
    ).toMatchObject({ kind: "success" });
    expect(fromCreditResult({ outcome: "payment_failed", failure: { code: "X", message: "거절" } })).toEqual({
      kind: "failure",
      title: CREDIT_RESULT_COPY.failureTitle,
      message: "거절",
      next: "retry",
    });
    expect(fromCreditResult({ outcome: "processing" })).toEqual({ kind: "processing", exhausted: true });
  });

  it("주문 조회: 환불된 주문은 outcome 없이 refunded(성공처럼 보이지 않음)", () => {
    for (const status of ["canceled", "partial_canceled"] as const) {
      const order = { ...ORDER, status, balance: { balance: 0, paidBalance: 0, bonusBalance: 0 } };
      expect(isOrderSettled(order)).toBe(true);
      expect(fromCreditOrder(order)).toEqual({ kind: "refunded" });
    }
  });

  it("주문 조회: succeeded / payment_failed(대체 문구) / 진행 중", () => {
    expect(fromCreditOrder({ ...ORDER, outcome: "succeeded" })).toEqual({
      kind: "success",
      order: { orderId: ID, amount: 30000, credits: 300, bonusCredits: 20 },
      balance: null,
    });
    expect(fromCreditOrder({ ...ORDER, status: "failed", outcome: "payment_failed" }, "토스 문구")).toMatchObject({ kind: "failure", message: "토스 문구" });
    expect(fromCreditOrder({ ...ORDER, status: "expired", outcome: "payment_failed" })).toMatchObject({ message: CREDIT_RESULT_COPY.failureMessage });
    const processing = { ...ORDER, status: "unknown" as const, outcome: "processing" as const };
    expect(isOrderSettled(processing)).toBe(false);
    expect(fromCreditOrder(processing)).toEqual({ kind: "processing", exhausted: true });
  });

  it("abort 응답 중 결과를 다시 봐야 하는 상태", () => {
    expect(abortNeedsOrderCheck("paid")).toBe(true);
    expect(abortNeedsOrderCheck("confirming")).toBe(true);
    expect(abortNeedsOrderCheck("unknown")).toBe(true);
    expect(abortNeedsOrderCheck("failed")).toBe(false);
    expect(abortNeedsOrderCheck("expired")).toBe(false);
  });
});
