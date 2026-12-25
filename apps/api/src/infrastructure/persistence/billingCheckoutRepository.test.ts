import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBillingCheckoutRepository } from "./billingCheckoutRepository";
import { createGuardianConsentRepository } from "./guardianConsentRepository";

/** 체인 호출을 기록하고 정해 둔 결과를 돌려주는 최소 Supabase 스텁(실제 연결 없음). */
function stubClient(result: { data: unknown; error: unknown }, rpcResult: { data: unknown; error: unknown } = { data: null, error: null }) {
  const calls: { table: string; ops: [string, unknown[]][] }[] = [];
  const rpc = vi.fn((_name: string, _args: Record<string, unknown>) => Promise.resolve(rpcResult));
  function from(table: string) {
    const call = { table, ops: [] as [string, unknown[]][] };
    calls.push(call);
    const chain: Record<string, unknown> = {};
    for (const method of ["select", "insert", "update", "eq", "neq", "in", "is", "lt", "gt", "order", "limit"]) {
      chain[method] = (...args: unknown[]) => {
        call.ops.push([method, args]);
        return chain;
      };
    }
    chain["maybeSingle"] = () => Promise.resolve(result);
    chain["then"] = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => Promise.resolve(result).then(resolve, reject);
    return chain;
  }
  return { client: { from, rpc } as unknown as SupabaseClient, calls, rpc };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("billingCheckoutRepository", () => {
  it("createOrder 23505(진행 중 주문 F3) → conflict", async () => {
    const stub = stubClient({ data: null, error: { code: "23505", message: "duplicate key value violates unique constraint" } });
    const repo = createBillingCheckoutRepository(() => stub.client);
    const result = await repo.createOrder({
      orderId: "pq_i_0123456789",
      userId: "u",
      subscriptionId: "s",
      kind: "initial",
      periodStart: new Date(),
      periodEnd: new Date(Date.now() + 1000),
      amount: 27000,
      orderName: "n",
    });
    expect(result).toEqual({ conflict: true });
  });

  it("claimSession은 started·본인·미만료 조건부 UPDATE이고, 0행이면 null", async () => {
    const stub = stubClient({ data: [], error: null });
    const repo = createBillingCheckoutRepository(() => stub.client);
    expect(await repo.claimSession("sid", "uid", "hash", new Date("2027-01-01T00:00:00Z"))).toBeNull();
    expect(stub.calls[0]?.ops).toEqual([
      ["update", [{ status: "confirming", auth_key_hash: "hash" }]],
      ["eq", ["id", "sid"]],
      ["eq", ["user_id", "uid"]],
      ["eq", ["status", "started"]],
      ["gt", ["expires_at", "2027-01-01T00:00:00.000Z"]],
      ["select", [expect.any(String)]],
    ]);
  });

  it("claimSession 23505(같은 authKey를 다른 세션이 씀) → null", async () => {
    const stub = stubClient({ data: null, error: { code: "23505", message: "dup" } });
    expect(await createBillingCheckoutRepository(() => stub.client).claimSession("sid", "uid", "hash", new Date())).toBeNull();
  });

  it("getSession: uuid 형식이 아니면(22P02) null", async () => {
    const stub = stubClient({ data: null, error: { code: "22P02", message: "invalid input syntax for type uuid" } });
    expect(await createBillingCheckoutRepository(() => stub.client).getSession("not-a-uuid")).toBeNull();
  });

  it("ensureCustomerKey는 customer_key is null 조건부로만 채운다", async () => {
    const stub = stubClient({ data: { customer_key: "8f14e45f-ceea-467a-9575-6a2b6a3c1b2d" }, error: null });
    const key = await createBillingCheckoutRepository(() => stub.client).ensureCustomerKey("uid");
    expect(key).toBe("8f14e45f-ceea-467a-9575-6a2b6a3c1b2d");
    const update = stub.calls[0];
    expect(update?.ops.find(([m]) => m === "is")).toEqual(["is", ["customer_key", null]]);
  });

  it("applyInitialPayment RPC 인자·결과 매핑", async () => {
    const stub = stubClient({ data: null, error: null }, { data: { applied: true, order_status: "paid", subscription_activated: true }, error: null });
    const repo = createBillingCheckoutRepository(() => stub.client);
    const result = await repo.applyInitialPayment({
      orderUuid: "o",
      paymentKey: "pk",
      approvedAt: new Date("2027-01-10T05:00:00Z"),
      periodEnd: new Date("2027-02-10T15:00:00Z"),
      anchorDay: 10,
      attemptId: "a",
      rawResponse: { status: "DONE" },
    });
    expect(result).toEqual({ applied: true, orderStatus: "paid", subscriptionActivated: true });
    expect(stub.rpc).toHaveBeenCalledWith("billing_apply_initial_payment", {
      p_order: "o",
      p_payment_key: "pk",
      p_approved_at: "2027-01-10T05:00:00.000Z",
      p_period_end: "2027-02-10T15:00:00.000Z",
      p_anchor_day: 10,
      p_attempt: { attempt_id: "a", raw_response: { status: "DONE" } },
    });
  });
});

describe("guardianConsentRepository", () => {
  it("revoke RPC 결과 매핑", async () => {
    const stub = stubClient(
      { data: null, error: null },
      { data: { applied: true, status: "revoked", provider: "toss", subscription_status: "cancel_scheduled", current_period_end: "2027-02-10T15:00:00+00:00" }, error: null },
    );
    const result = await createGuardianConsentRepository(() => stub.client).revoke("hash");
    expect(result).toEqual({
      applied: true,
      status: "revoked",
      provider: "toss",
      subscriptionStatus: "cancel_scheduled",
      currentPeriodEnd: new Date("2027-02-10T15:00:00Z"),
    });
    // IP·브라우저 정보는 저장하지 않는다(정책 2026-12 P1b) — RPC 시그니처는 유지하고 null을 넘긴다.
    expect(stub.rpc).toHaveBeenCalledWith("billing_guardian_revoke", { p_revoke_hash: "hash", p_ip: null, p_ua: null });
  });

  it("insertPending 23505(학생당 pending 1건) → conflict", async () => {
    const stub = stubClient({ data: null, error: { code: "23505", message: "dup" } });
    const result = await createGuardianConsentRepository(() => stub.client).insertPending({
      id: "g",
      userId: "u",
      guardianName: "김보호",
      guardianRelation: "mother",
      guardianContactEncrypted: "v1:a:b:c",
      guardianContactMasked: "pa****@example.com",
      tokenHash: "h",
      tokenExpiresAt: new Date(),
      scope: "subscription",
      shownPlanId: "basic_monthly",
      shownAmount: 27000,
      shownInterval: "month",
      termsVersion: "v",
      sendCount: 0,
      createdAt: new Date(),
    });
    expect(result).toEqual({ conflict: true });
  });
});

describe("고착 세션 인수 CAS", () => {
  it("confirming·같은 authKey 해시·updated_at < staleBefore 조건부 UPDATE, 0행이면 null", async () => {
    const stub = stubClient({ data: [], error: null });
    const repo = createBillingCheckoutRepository(() => stub.client);
    expect(await repo.takeOverStaleSession("sid", "uid", "hash", new Date("2027-01-01T00:00:00Z"))).toBeNull();
    expect(stub.calls[0]?.ops).toEqual([
      ["update", [{ status: "confirming" }]],
      ["eq", ["id", "sid"]],
      ["eq", ["user_id", "uid"]],
      ["eq", ["status", "confirming"]],
      ["eq", ["auth_key_hash", "hash"]],
      ["lt", ["updated_at", "2027-01-01T00:00:00.000Z"]],
      ["select", [expect.any(String)]],
    ]);
  });

  it("보호자 이름 오답은 원자적 증가 RPC를 부른다", async () => {
    const stub = stubClient({ data: null, error: null }, { data: { applied: true, name_attempts: 3, status: "pending" }, error: null });
    expect(await createGuardianConsentRepository(() => stub.client).recordNameMismatch("gid", 5)).toBe(3);
    expect(stub.rpc).toHaveBeenCalledWith("billing_guardian_name_mismatch", { p_id: "gid", p_max: 5 });
  });
});
