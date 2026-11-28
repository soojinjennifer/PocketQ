import type { PaymentItem } from "shared-types";
import { describe, expect, it } from "vitest";
import { toPaymentTableRow } from "./paymentRows";

const ITEM: PaymentItem = {
  id: "ord-1",
  provider: "toss",
  kind: "initial",
  paidAt: "2026-12-30T03:00:00.000Z",
  paidDate: "2026-12-30",
  periodStart: "2026-12-30T03:00:00.000Z",
  periodEnd: "2027-01-29T15:00:00.000Z",
  periodStartDate: "2026-12-30",
  periodLastDay: "2027-01-29",
  amount: 27000,
  status: "paid",
  statusLabel: "완료",
  receiptUrl: "https://receipt.test/1",
  receiptNote: null,
};

describe("toPaymentTableRow", () => {
  it("서버 날짜·금액·상태 문구를 표시용 글자로(계산 없음)", () => {
    expect(toPaymentTableRow(ITEM)).toEqual({
      id: "ord-1",
      paidDate: "2026.12.30",
      period: "12.30 ~ 1.29",
      amount: "27,000원",
      status: "완료",
      receiptUrl: "https://receipt.test/1",
    });
  });

  it("금액 모름(Apple)은 '-', 영수증 없으면 receiptUrl 없음", () => {
    const row = toPaymentTableRow({ ...ITEM, provider: "apple", kind: "apple", amount: null, receiptUrl: null, statusLabel: "실패" });
    expect(row.amount).toBe("-");
    expect(row.status).toBe("실패");
    expect(row).not.toHaveProperty("receiptUrl");
  });
});
