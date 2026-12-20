import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { createCreditOrderRepository, creditOrderRepository, mapCreditOrder } from "./creditOrderRepository";

function clientReturning(result: { data: unknown; error: { code: string; message: string } | null }) {
  const builder = {
    select: () => builder,
    eq: () => builder,
    maybeSingle: () => Promise.resolve(result),
  };
  const rpc = vi.fn(() => Promise.resolve(result));
  return { client: { from: () => builder, rpc } as unknown as SupabaseClient, rpc };
}

describe("creditOrderRepository", () => {
  it("DB 활성화 전 기본 인스턴스: 읽기는 빈 값(충전 결제 닫힘), 쓰기는 거부 — Supabase를 부르지 않는다", async () => {
    expect(await creditOrderRepository.getRefundNotice()).toBeNull();
    expect(await creditOrderRepository.findInflightOrder("u")).toBeNull();
    expect(await creditOrderRepository.listOpenRefunds(5)).toEqual([]);
    await expect(creditOrderRepository.applyPaid({ orderId: "x", paymentKey: null, totalAmount: 1, approvedAt: null, raw: null })).rejects.toThrow(/활성화/);
  });

  it("credit_refund_notice: 컬럼 없음(C2 SQL 전) → null, 공백 → null, 값 → 그대로, 그 밖의 오류는 던진다", async () => {
    expect(await createCreditOrderRepository(() => clientReturning({ data: null, error: { code: "42703", message: "no column" } }).client).getRefundNotice()).toBeNull();
    expect(await createCreditOrderRepository(() => clientReturning({ data: { credit_refund_notice: "   " }, error: null }).client).getRefundNotice()).toBeNull();
    expect(await createCreditOrderRepository(() => clientReturning({ data: { credit_refund_notice: "요약" }, error: null }).client).getRefundNotice()).toBe("요약");
    await expect(createCreditOrderRepository(() => clientReturning({ data: null, error: { code: "08006", message: "down" } }).client).getRefundNotice()).rejects.toBeTruthy();
  });

  it("RPC 응답 매핑: 알 수 없는 outcome은 던진다", async () => {
    const { client } = clientReturning({ data: { outcome: "weird" }, error: null });
    await expect(createCreditOrderRepository(() => client).beginConfirm("cr_x")).rejects.toThrow(/형식/);
  });

  it("mapCreditOrder: 상태 형식이 틀리면 던진다, 날짜·숫자 변환", () => {
    expect(() => mapCreditOrder({ id: "1", order_id: "cr_1", pack_id: "p", status: "weird", created_at: "2027-01-01T00:00:00Z" })).toThrow();
    const order = mapCreditOrder({
      id: "1",
      order_id: "cr_1",
      pack_id: "p",
      status: "paid",
      amount: 30000,
      paid_credits: 300,
      bonus_credits: 20,
      paid_at: "2027-01-10T05:00:00Z",
      created_at: "2027-01-10T04:59:00Z",
      user_id: null,
    });
    expect(order).toMatchObject({ status: "paid", amount: 30000, userId: null, paidAt: new Date("2027-01-10T05:00:00Z") });
  });
});
