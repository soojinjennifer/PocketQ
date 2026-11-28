import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBillingOpsRepository } from "./billingOpsRepository";

/** 체인 호출을 기록하고 정해 둔 결과를 돌려주는 최소 Supabase 스텁(실제 연결 없음). */
function stubClient(result: { data: unknown; error: unknown }, rpcResult: { data: unknown; error: unknown } = { data: null, error: null }) {
  const calls: { table: string; ops: [string, unknown[]][] }[] = [];
  const rpc = vi.fn((_name: string, _args: Record<string, unknown>) => Promise.resolve(rpcResult));
  function from(table: string) {
    const call = { table, ops: [] as [string, unknown[]][] };
    calls.push(call);
    const chain: Record<string, unknown> = {};
    for (const method of ["select", "insert", "update", "eq", "neq", "in", "is", "lt", "lte", "gt", "or", "not", "order", "limit"]) {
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
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("billingOpsRepository.getOpsSettings — 기본 닫힘", () => {
  it("3단계 컬럼 없음(42703) → null(갱신 닫힘)", async () => {
    const stub = stubClient({ data: null, error: { code: "42703", message: "column does not exist" } });
    expect(await createBillingOpsRepository(() => stub.client).getOpsSettings()).toBeNull();
  });

  it("조회 실패 → null, 행 없음 → null", async () => {
    expect(await createBillingOpsRepository(() => stubClient({ data: null, error: { code: "57014" } }).client).getOpsSettings()).toBeNull();
    expect(await createBillingOpsRepository(() => stubClient({ data: null, error: null }).client).getOpsSettings()).toBeNull();
  });

  it("값 그대로 읽고 60초 캐시한다. dry_run 값이 없으면 dry-run으로 본다", async () => {
    let now = 0;
    const stub = stubClient({ data: { renewals_enabled: true, renewal_dry_run: null }, error: null });
    const repo = createBillingOpsRepository(() => stub.client, { nowMs: () => now });
    expect(await repo.getOpsSettings()).toEqual({ renewalsEnabled: true, renewalDryRun: true });
    now = 59_000;
    await repo.getOpsSettings();
    expect(stub.calls).toHaveLength(1);
    now = 61_000;
    await repo.getOpsSettings();
    expect(stub.calls).toHaveLength(2);
    expect(stub.calls[0]?.ops[0]).toEqual(["select", ["renewals_enabled,renewal_dry_run"]]);
  });
});

describe("billingOpsRepository RPC 매핑", () => {
  it("claimRenewal은 billing_claim_renewal에 ISO 시각으로 넘기고 outcome을 검증한다", async () => {
    const stub = stubClient({ data: null, error: null }, { data: { outcome: "claimed", order_uuid: "o-1" }, error: null });
    const repo = createBillingOpsRepository(() => stub.client);
    const result = await repo.claimRenewal({
      subscriptionId: "s-1",
      now: new Date("2027-02-14T18:00:00Z"),
      orderId: "pq_n_x_20270216",
      amount: 27000,
      orderName: "n",
      periodEnd: new Date("2027-03-15T15:00:00Z"),
    });
    expect(result).toEqual({ outcome: "claimed", orderUuid: "o-1" });
    expect(stub.rpc).toHaveBeenCalledWith("billing_claim_renewal", {
      p_subscription: "s-1",
      p_now: "2027-02-14T18:00:00.000Z",
      p_order_id: "pq_n_x_20270216",
      p_amount: 27000,
      p_order_name: "n",
      p_period_end: "2027-03-15T15:00:00.000Z",
    });
  });

  it("모르는 outcome·RPC 오류는 예외(조용히 넘어가지 않는다)", async () => {
    const bad = createBillingOpsRepository(() => stubClient({ data: null, error: null }, { data: { outcome: "weird" }, error: null }).client);
    await expect(bad.cancelSubscription("u", new Date())).rejects.toThrow();
    const failing = createBillingOpsRepository(() => stubClient({ data: null, error: null }, { data: null, error: { code: "42883" } }).client);
    await expect(failing.undoCancel("u", new Date())).rejects.toEqual({ code: "42883" });
  });

  it("tryAcquireLease는 RPC boolean을 그대로 쓴다", async () => {
    const stub = stubClient({ data: null, error: null }, { data: false, error: null });
    expect(await createBillingOpsRepository(() => stub.client).tryAcquireLease("billing_tick", "h", 600)).toBe(false);
  });
});
