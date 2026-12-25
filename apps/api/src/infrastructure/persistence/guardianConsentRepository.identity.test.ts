/**
 * 보호자 동의 저장소의 본인확인 부분(2026-12-24): RPC 인자, 마이그레이션 적용 전 호환(예전 컬럼·5인자 decide), 매핑.
 * 실제 연결 없는 최소 Supabase 스텁.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createGuardianConsentRepository } from "./guardianConsentRepository";

interface Result {
  data: unknown;
  error: unknown;
}

function stubClient(results: Result[], rpcResult: Result = { data: null, error: null }) {
  const calls: { table: string; ops: [string, unknown[]][] }[] = [];
  const rpc = vi.fn((_name: string, _args: Record<string, unknown>) => Promise.resolve(rpcResult));
  let index = 0;
  function next(): Result {
    const result = results[Math.min(index, results.length - 1)] ?? { data: null, error: null };
    index += 1;
    return result;
  }
  function from(table: string) {
    const call = { table, ops: [] as [string, unknown[]][] };
    calls.push(call);
    const chain: Record<string, unknown> = {};
    for (const method of ["select", "insert", "update", "eq", "not", "order", "limit"]) {
      chain[method] = (...args: unknown[]) => {
        call.ops.push([method, args]);
        return chain;
      };
    }
    chain["maybeSingle"] = () => Promise.resolve(next());
    chain["then"] = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => Promise.resolve(next()).then(resolve, reject);
    return chain;
  }
  return { client: { from, rpc } as unknown as SupabaseClient, calls, rpc };
}

const ROW = {
  id: "g1",
  user_id: "u1",
  guardian_name: "김보호",
  guardian_relation: "mother",
  guardian_contact: "v1:a:b:c",
  guardian_contact_masked: null,
  token_hash: "h",
  token_expires_at: "2027-01-20T00:00:00Z",
  status: "pending",
  shown_plan_id: "basic_monthly",
  shown_amount: 27000,
  shown_interval: "month",
  terms_version: "v",
  decided_at: null,
  revoked_at: null,
  send_count: 1,
  last_sent_at: null,
  name_attempts: 0,
  created_at: "2027-01-13T00:00:00Z",
};

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("guardianConsentRepository 본인확인", () => {
  it("본인확인 컬럼을 읽어 매핑한다", async () => {
    const stub = stubClient([
      {
        data: {
          ...ROW,
          identity_verification_id: "gv_" + "a".repeat(32),
          identity_verification_issued_at: "2027-01-15T05:00:00Z",
          identity_verified_at: "2027-01-15T05:01:00Z",
          identity_verification_method: "portone_kg_inicis_unified",
          identity_verification_start_count: 2,
          identity_verification_start_day: "2027-01-15",
        },
        error: null,
      },
    ]);
    const record = await createGuardianConsentRepository(() => stub.client).findByIdentityVerificationId("gv_" + "a".repeat(32));
    expect(record).toMatchObject({
      identityVerificationId: "gv_" + "a".repeat(32),
      identityVerifiedAt: new Date("2027-01-15T05:01:00Z"),
      identityVerificationMethod: "portone_kg_inicis_unified",
      identityVerificationStartCount: 2,
      identityVerificationStartDay: "2027-01-15",
    });
    expect(stub.calls[0]?.ops).toContainEqual(["eq", ["identity_verification_id", "gv_" + "a".repeat(32)]]);
  });

  it("마이그레이션 적용 전(컬럼 없음 42703)에는 예전 컬럼으로 다시 읽는다. 다음 호출은 다시 새 컬럼부터(적용 뒤 재시작 불필요)", async () => {
    const missing = { data: null, error: { code: "42703", message: "column guardian_consents.identity_verification_id does not exist" } };
    const stub = stubClient([missing, { data: ROW, error: null }, { data: [ROW], error: null }]);
    const repo = createGuardianConsentRepository(() => stub.client);
    const record = await repo.findByTokenHash("h");
    expect(record).toMatchObject({ id: "g1", identityVerificationId: null, identityVerifiedAt: null, identityVerificationStartCount: 0 });
    const selects = stub.calls.map((call) => String(call.ops.find(([op]) => op === "select")?.[1][0]));
    expect(selects[0]).toContain("identity_verification_id");
    expect(selects[1]).not.toContain("identity_");
    await repo.findPending("u1");
    expect(String(stub.calls[2]?.ops.find(([op]) => op === "select")?.[1][0])).toContain("identity_verification_id");
  });

  it("다른 오류는 그대로 던진다", async () => {
    const stub = stubClient([{ data: null, error: { code: "42P01", message: "relation does not exist" } }]);
    await expect(createGuardianConsentRepository(() => stub.client).findByTokenHash("h")).rejects.toMatchObject({ code: "42P01" });
    expect(stub.calls).toHaveLength(1);
  });

  it("updatePending은 본인확인 값을 직접 쓰지 않는다(DB 트리거가 비운다)", async () => {
    const stub = stubClient([{ data: [ROW], error: null }]);
    await createGuardianConsentRepository(() => stub.client).updatePending("g1", {
      guardianName: "김보호",
      guardianRelation: "mother",
      guardianContactEncrypted: "v1:a:b:c",
      guardianContactMasked: "m",
      tokenHash: "h2",
      tokenExpiresAt: new Date("2027-01-22T00:00:00Z"),
      scope: "subscription",
      shownPlanId: "basic_monthly",
      shownAmount: 27000,
      shownInterval: "month",
      termsVersion: "v",
      sendCount: 1,
    });
    const update = stub.calls[0]?.ops.find(([op]) => op === "update")?.[1][0] as Record<string, unknown>;
    expect(Object.keys(update).some((key) => key.startsWith("identity_"))).toBe(false);
  });

  it("findApproved(requireIdentity)는 identity_verified_at not null 조건을 붙인다", async () => {
    const stub = stubClient([{ data: [], error: null }]);
    const repo = createGuardianConsentRepository(() => stub.client);
    await repo.findApproved("u1", { planId: "basic_monthly", amount: 27000, interval: "month", requireIdentity: true });
    expect(stub.calls[0]?.ops).toContainEqual(["not", ["identity_verified_at", "is", null]]);
    await repo.findApproved("u1", { planId: "basic_monthly", amount: 27000, interval: "month" });
    expect(stub.calls[1]?.ops.some(([op]) => op === "not")).toBe(false);
  });

  it("decide: 본인확인이 필요할 때만 p_require_identity를 넘긴다(아니면 예전 5인자 호출), identity_required 이유를 읽는다", async () => {
    const stub = stubClient([], { data: { applied: false, status: "pending", reason: "identity_required" }, error: null });
    const repo = createGuardianConsentRepository(() => stub.client);
    expect(await repo.decide({ tokenHash: "h", decision: "approve", revokeHash: "r", requireIdentity: true })).toEqual({
      applied: false,
      status: "pending",
      identityRequired: true,
    });
    expect(stub.rpc).toHaveBeenLastCalledWith("billing_guardian_decide", {
      p_token_hash: "h",
      p_decision: "approve",
      p_ip: null,
      p_ua: null,
      p_revoke_hash: "r",
      p_require_identity: true,
    });
    await repo.decide({ tokenHash: "h", decision: "decline", revokeHash: null, requireIdentity: false });
    expect(stub.rpc).toHaveBeenLastCalledWith("billing_guardian_decide", { p_token_hash: "h", p_decision: "decline", p_ip: null, p_ua: null, p_revoke_hash: null });
  });

  it("issue·mark RPC 인자와 결과", async () => {
    const stub = stubClient([], { data: { applied: false, reason: "rate_limited" }, error: null });
    const repo = createGuardianConsentRepository(() => stub.client);
    expect(await repo.issueIdentityVerification("g1", "gv_x", 5)).toEqual({ applied: false, reason: "rate_limited" });
    expect(stub.rpc).toHaveBeenLastCalledWith("billing_guardian_identity_issue", { p_id: "g1", p_verification_id: "gv_x", p_max: 5 });

    const marked = stubClient([], { data: { applied: true, verified_at: "2027-01-15T05:01:00Z" }, error: null });
    expect(await createGuardianConsentRepository(() => marked.client).markIdentityVerified({ id: "g1", identityVerificationId: "gv_x", method: "m" })).toEqual(
      new Date("2027-01-15T05:01:00Z"),
    );
    expect(marked.rpc).toHaveBeenLastCalledWith("billing_guardian_identity_mark_verified", { p_id: "g1", p_verification_id: "gv_x", p_method: "m" });
  });
});

describe("충전 동의(scope credit_packs) 저장소 호환", () => {
  it("SQL 적용 전 구독 조회는 예전 컬럼으로 동작하고 scope는 subscription이다", async () => {
    const missing = { data: null, error: { code: "42703", message: "column guardian_consents.scope does not exist" } };
    const stub = stubClient([missing, { data: ROW, error: null }]);
    const record = await createGuardianConsentRepository(() => stub.client).findByTokenHash("h");
    expect(record).toMatchObject({ id: "g1", scope: "subscription", credit: null, consumedOrderId: null });
  });

  it("구독 조회는 충전 행을 섞지 않는다", async () => {
    const stub = stubClient([{ data: [], error: null }]);
    await createGuardianConsentRepository(() => stub.client).findPending("u1");
    expect(stub.calls[0]?.ops).toContainEqual(["not", ["shown_plan_id", "is", null]]);
  });

  it("충전 행의 조건을 읽는다", async () => {
    const creditRow = {
      ...ROW,
      scope: "credit_packs",
      shown_plan_id: null,
      shown_amount: 30000,
      shown_interval: null,
      shown_pack_id: "credit_30000",
      shown_credits: 300,
      shown_bonus_credits: 20,
      shown_credits_per_problem: 10,
      shown_won_per_credit: 100,
      shown_pricing_version: "cpp10-wpc100",
      consumed_order_id: null,
    };
    const stub = stubClient([{ data: creditRow, error: null }]);
    const record = await createGuardianConsentRepository(() => stub.client).findByTokenHash("h");
    expect(record).toMatchObject({
      scope: "credit_packs",
      credit: { packId: "credit_30000", amount: 30000, credits: 300, bonusCredits: 20, creditsPerProblem: 10, wonPerCredit: 100, pricingVersion: "cpp10-wpc100" },
    });
  });
});

describe("purgeUnused", () => {
  it("삭제·비움 건수를 더해 돌려주고, SQL 적용 전이면 0, 다른 오류는 던진다", async () => {
    const applied = stubClient([], { data: { deleted: 2, scrubbed: 1 }, error: null });
    expect(await createGuardianConsentRepository(() => applied.client).purgeUnused(200)).toBe(3);
    expect(applied.rpc).toHaveBeenCalledWith("billing_guardian_consents_purge", { p_limit: 200 });

    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const missing = stubClient([], { data: null, error: { code: "PGRST202", message: "Could not find the function" } });
    expect(await createGuardianConsentRepository(() => missing.client).purgeUnused(200)).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();

    const broken = stubClient([], { data: null, error: { code: "57014", message: "timeout" } });
    await expect(createGuardianConsentRepository(() => broken.client).purgeUnused(200)).rejects.toMatchObject({ code: "57014" });
  });
});
