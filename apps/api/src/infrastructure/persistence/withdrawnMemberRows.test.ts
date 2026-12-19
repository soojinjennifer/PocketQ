/**
 * 정책 2026-12 P1b — 탈퇴 회원(auth.users 삭제, FK set null) 행을 운영 매퍼가 그대로 읽는다. 값을 지어내지 않고 userId는 null이다.
 * 환불 재전송·대사·관리자 환불·세션 고착 정리가 이 행 때문에 멈추지 않아야 한다(약관 v1.2 제11조 3항).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { mapOrderRow, mapSessionRow, mapSubscriptionRow } from "./billingCheckoutRepository";
import { mapManagedSubscription } from "./billingOpsRepository";
import { createGuardianConsentRepository } from "./guardianConsentRepository";

const ORDER = {
  id: "11111111-1111-4111-8111-111111111111",
  order_id: "pq_i_0123456789",
  user_id: null,
  subscription_id: "22222222-2222-4222-8222-222222222222",
  kind: "initial",
  period_start: "2027-01-15T05:00:00.000Z",
  period_end: "2027-02-15T15:00:00.000Z",
  amount: 27000,
  order_name: "수풀잉 Basic 1개월",
  status: "paid",
  created_at: "2027-01-15T05:00:00.000Z",
};

const SUBSCRIPTION = {
  id: "22222222-2222-4222-8222-222222222222",
  user_id: null,
  plan_id: "basic_monthly",
  provider: "toss",
  status: "refunded",
  billing_method_id: null,
  billing_anchor_day: 15,
  current_period_start: "2027-01-15T05:00:00.000Z",
  current_period_end: "2027-02-15T15:00:00.000Z",
  created_at: "2027-01-15T05:00:00.000Z",
};

describe("탈퇴 회원 행(user_id null)", () => {
  it("주문 매퍼: userId null, 나머지는 그대로", () => {
    expect(mapOrderRow(ORDER)).toMatchObject({ id: ORDER.id, orderId: ORDER.order_id, userId: null, subscriptionId: ORDER.subscription_id, status: "paid", amount: 27000 });
  });

  it("구독 매퍼(결제·운영 둘 다): userId null", () => {
    expect(mapSubscriptionRow(SUBSCRIPTION)).toMatchObject({ id: SUBSCRIPTION.id, userId: null, status: "refunded" });
    expect(mapManagedSubscription(SUBSCRIPTION)).toMatchObject({ id: SUBSCRIPTION.id, userId: null, status: "refunded", billingAnchorDay: 15 });
  });

  it("결제 세션 매퍼: userId null(대사의 세션 고착 정리가 멈추지 않는다)", () => {
    const session = mapSessionRow({
      id: "33333333-3333-4333-8333-333333333333",
      user_id: null,
      consent_id: null,
      kind: "initial",
      target_subscription_id: null,
      status: "confirming",
      auth_key_hash: null,
      billing_method_id: null,
      subscription_id: null,
      payment_order_id: ORDER.id,
      result: null,
      expires_at: "2027-01-15T06:00:00.000Z",
      created_at: "2027-01-15T05:00:00.000Z",
      updated_at: "2027-01-15T05:00:00.000Z",
    });
    expect(session).toMatchObject({ userId: null, paymentOrderId: ORDER.id });
  });

  it("user_id 말고 필수 값이 비면 여전히 거부한다(값을 지어내지 않음)", () => {
    expect(() => mapOrderRow({ ...ORDER, order_id: null })).toThrow();
  });

  it("보호자 공개 링크: 학생이 탈퇴한 동의는 없는 링크(null)", async () => {
    const row = { id: "g1", user_id: null, guardian_name: "김보호", guardian_relation: "mother", guardian_contact: "enc", token_hash: "h", status: "approved" };
    const chain = {
      select: () => chain,
      eq: () => chain,
      maybeSingle: () => Promise.resolve({ data: row, error: null }),
    };
    const repo = createGuardianConsentRepository(() => ({ from: () => chain }) as unknown as SupabaseClient);
    expect(await repo.findByTokenHash("h")).toBeNull();
    expect(await repo.findByRevokeHash("h")).toBeNull();
  });
});
