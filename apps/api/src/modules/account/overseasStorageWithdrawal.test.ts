/**
 * 정책 2026-12 P1b — 해외 서버 저장 동의 철회(=계정 삭제). 서비스 단위 + 실제 `createApp` 라우트 통합(supertest).
 * 결제 상태 읽기·삭제는 가짜로, 동의 기록은 메모리 `FakeConsentRepository`로 바꾼다. 실제 Supabase 호출 없음.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountWithdrawalReader, WithdrawalSubscriptionSnapshot } from "../../infrastructure/persistence/accountWithdrawalRepository";
import { FakeConsentRepository } from "../../test-support/fakeConsentRepository";

const getUserMock = vi.fn();
vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ auth: { getUser: getUserMock } })),
}));

const { createApp } = await import("../../app");
const { FakeLLMAdapter } = await import("../../infrastructure/ai/fake-adapter");
const { createAccountWithdrawalReader } = await import("../../infrastructure/persistence/accountWithdrawalRepository");
const { createOverseasStorageWithdrawalService, WITHDRAWAL_MESSAGES } = await import("./overseasStorageWithdrawalService");

const USER = "withdraw-user-1";
const AUTH = { Authorization: "Bearer valid-token" };
const NOW = new Date("2027-01-10T03:00:00.000Z");
const LATER = new Date("2027-02-01T00:00:00.000Z");
const EARLIER = new Date("2027-01-01T00:00:00.000Z");

interface ReaderState {
  refund: boolean;
  sub: WithdrawalSubscriptionSnapshot | null;
  paid: number;
  bonus: number;
  fail: boolean;
}

function fakeReader(state: ReaderState): AccountWithdrawalReader {
  const guard = <T>(value: T): Promise<T> => (state.fail ? Promise.reject(new Error("db down")) : Promise.resolve(value));
  return {
    hasUnsettledRefund: () => guard(state.refund),
    latestSubscription: () => guard(state.sub),
    creditBalances: () => guard({ paid: state.paid, bonus: state.bonus }),
  };
}

function world(overrides: Partial<ReaderState> = {}) {
  const state: ReaderState = { refund: false, sub: null, paid: 0, bonus: 0, fail: false, ...overrides };
  const consent = new FakeConsentRepository(() => NOW);
  const deleteUser = vi.fn<(userId: string) => Promise<void>>(() => Promise.resolve());
  const service = createOverseasStorageWithdrawalService({ reader: fakeReader(state), consent, deleteUser, clock: () => NOW });
  const app = createApp(new FakeLLMAdapter(), undefined, { account: { storageWithdrawal: service } });
  return { state, consent, deleteUser, service, app };
}

const toss = (status: WithdrawalSubscriptionSnapshot["status"], end: Date | null): WithdrawalSubscriptionSnapshot => ({ provider: "toss", status, currentPeriodEnd: end });
const apple = (status: WithdrawalSubscriptionSnapshot["status"], end: Date | null): WithdrawalSubscriptionSnapshot => ({ provider: "apple", status, currentPeriodEnd: end });

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  getUserMock.mockReset();
  getUserMock.mockResolvedValue({ data: { user: { id: USER, user_metadata: { grade: "M2" } } }, error: null });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("preview — 막힘 4종·허용·남은 이용", () => {
  const cases: [string, Partial<ReaderState>, string | null, { paidCredits: number; bonusCredits: number; basicPeriodEnd: string | null }][] = [
    ["환불 진행(requested·unknown·failed)", { refund: true, sub: toss("active", LATER) }, "refund_in_progress", { paidCredits: 0, bonusCredits: 0, basicPeriodEnd: LATER.toISOString() }],
    ["토스 active 기간 남음", { sub: toss("active", LATER) }, "toss_paid_period", { paidCredits: 0, bonusCredits: 0, basicPeriodEnd: LATER.toISOString() }],
    ["토스 cancel_scheduled 기간 남음", { sub: toss("cancel_scheduled", LATER) }, "toss_paid_period", { paidCredits: 0, bonusCredits: 0, basicPeriodEnd: LATER.toISOString() }],
    ["토스 past_due 기간 남음", { sub: toss("past_due", LATER) }, "toss_paid_period", { paidCredits: 0, bonusCredits: 0, basicPeriodEnd: LATER.toISOString() }],
    ["Apple active 기간 남음", { sub: apple("active", LATER) }, "apple_subscription", { paidCredits: 0, bonusCredits: 0, basicPeriodEnd: LATER.toISOString() }],
    ["Apple cancel_scheduled 기간 남음", { sub: apple("cancel_scheduled", LATER) }, "apple_subscription", { paidCredits: 0, bonusCredits: 0, basicPeriodEnd: LATER.toISOString() }],
    ["유상 크레딧 남음", { paid: 30, bonus: 5 }, "credits_remaining", { paidCredits: 30, bonusCredits: 5, basicPeriodEnd: null }],
    ["무상(보너스) 크레딧만 → 허용(안내만)", { bonus: 7 }, null, { paidCredits: 0, bonusCredits: 7, basicPeriodEnd: null }],
    ["토스 기간 끝남 → 허용", { sub: toss("active", EARLIER) }, null, { paidCredits: 0, bonusCredits: 0, basicPeriodEnd: null }],
    ["토스 expired·refunded → 허용", { sub: toss("refunded", LATER) }, null, { paidCredits: 0, bonusCredits: 0, basicPeriodEnd: null }],
    ["Apple past_due → 허용", { sub: apple("past_due", LATER) }, null, { paidCredits: 0, bonusCredits: 0, basicPeriodEnd: null }],
    ["결제 기록 없음 → 허용", {}, null, { paidCredits: 0, bonusCredits: 0, basicPeriodEnd: null }],
  ];
  it.each(cases)("%s", async (_label, state, blocker, remaining) => {
    const w = world(state);
    const res = await request(w.app).get("/api/account/overseas-storage-withdrawal/preview").set(AUTH);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      allowed: blocker === null,
      blocker,
      message: WITHDRAWAL_MESSAGES[(blocker ?? "allowed") as keyof typeof WITHDRAWAL_MESSAGES],
      remaining,
    });
    expect(w.deleteUser).not.toHaveBeenCalled();
    expect(w.consent.events).toHaveLength(0);
  });

  it("결제 상태를 읽지 못하면 503(fail-closed)", async () => {
    const w = world({ fail: true });
    const res = await request(w.app).get("/api/account/overseas-storage-withdrawal/preview").set(AUTH);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("internal_unavailable");
  });

  it("토큰 없음 401", async () => {
    const w = world();
    expect((await request(w.app).get("/api/account/overseas-storage-withdrawal/preview")).status).toBe(401);
  });
});

describe("POST /api/account/overseas-storage-withdrawal", () => {
  const post = (app: ReturnType<typeof world>["app"], key = "withdraw-key-0001") =>
    request(app).post("/api/account/overseas-storage-withdrawal").set(AUTH).send({ idempotencyKey: key });

  it.each([
    ["refund_in_progress", { refund: true }],
    ["toss_paid_period", { sub: toss("active", LATER) }],
    ["apple_subscription", { sub: apple("active", LATER) }],
    ["credits_remaining", { paid: 1 }],
  ] as const)("막힘 %s → 409 withdrawal_blocked, 기록 0·삭제 0", async (reason, state) => {
    const w = world(state);
    const res = await post(w.app);
    expect(res.status).toBe(409);
    expect(res.body.error).toEqual({ code: "withdrawal_blocked", message: WITHDRAWAL_MESSAGES[reason], details: { reason } });
    expect(w.deleteUser).not.toHaveBeenCalled();
    expect(w.consent.events).toHaveLength(0);
  });

  it("허용 → 204, storage·ai_processing withdraw 2행 + deleteUser 1회", async () => {
    const w = world({ bonus: 3 });
    const res = await post(w.app);
    expect(res.status).toBe(204);
    expect(res.text).toBe("");
    expect(w.deleteUser).toHaveBeenCalledTimes(1);
    expect(w.deleteUser).toHaveBeenCalledWith(USER);
    expect(w.consent.events.map((e) => [e.consentType, e.scope["bundle"], e.action, e.subjectUserId, e.actorType, e.retentionClass])).toEqual([
      ["overseas_transfer", "storage", "withdraw", USER, "self", "membership"],
      ["overseas_transfer", "ai_processing", "withdraw", USER, "self", "membership"],
    ]);
    expect(w.consent.events.map((e) => e.idempotencyKey)).toEqual([
      `storage-withdrawal:${USER}:withdraw-key-0001:storage`,
      `storage-withdrawal:${USER}:withdraw-key-0001:ai_processing`,
    ]);
  });

  it("삭제 실패 → 500, 같은 키 재시도는 기록을 다시 남기지 않고 삭제만 다시 시도", async () => {
    const w = world();
    w.deleteUser.mockRejectedValueOnce(new Error("auth down"));
    const first = await post(w.app);
    expect(first.status).toBe(500);
    expect(first.body.error.code).toBe("internal_error");
    expect(w.consent.events).toHaveLength(2);
    const second = await post(w.app);
    expect(second.status).toBe(204);
    expect(w.consent.events).toHaveLength(2);
    expect(w.deleteUser).toHaveBeenCalledTimes(2);
  });

  it("동의 저장소 테이블 없음 → 503, 삭제하지 않는다", async () => {
    const w = world();
    w.consent.missingTable = true;
    const res = await post(w.app);
    expect(res.status).toBe(503);
    expect(w.deleteUser).not.toHaveBeenCalled();
  });

  it("막힘은 POST에서 다시 검사한다(미리보기 뒤 상태가 바뀜)", async () => {
    const w = world();
    expect((await request(w.app).get("/api/account/overseas-storage-withdrawal/preview").set(AUTH)).body.allowed).toBe(true);
    w.state.sub = toss("active", LATER);
    expect((await post(w.app)).status).toBe(409);
    expect(w.deleteUser).not.toHaveBeenCalled();
  });

  it.each([{}, { idempotencyKey: "short" }, { idempotencyKey: "bad key with spaces" }])("본문 형식 오류 %o → 400", async (body) => {
    const w = world();
    const res = await request(w.app).post("/api/account/overseas-storage-withdrawal").set(AUTH).send(body);
    expect(res.status).toBe(400);
    expect(w.deleteUser).not.toHaveBeenCalled();
  });
});

describe("createAccountWithdrawalReader(기본 결제 상태 읽기)", () => {
  it("결제 DB 비활성이면 Supabase를 부르지 않고 없음", async () => {
    const from = vi.fn();
    const ops = { getLatestSubscription: vi.fn() };
    const reader = createAccountWithdrawalReader({
      client: () => ({ from }) as unknown as SupabaseClient,
      ops,
      credits: { getBalanceDetail: () => Promise.resolve({ hasAccount: false, balance: 0, paid: 0, bonus: 0 }) },
      databaseActive: () => false,
    });
    expect(await reader.hasUnsettledRefund(USER)).toBe(false);
    expect(await reader.latestSubscription(USER)).toBeNull();
    expect(from).not.toHaveBeenCalled();
    expect(ops.getLatestSubscription).not.toHaveBeenCalled();
  });

  it("환불 조회: 회원 주문으로 묶고 requested·unknown·failed만 본다 / 테이블 없음은 없음", async () => {
    const calls: [string, unknown[]][] = [];
    let result: { data: unknown; error: { code: string } | null } = { data: [{ id: "r1" }], error: null };
    const builder = {
      select: (...args: unknown[]) => (calls.push(["select", args]), builder),
      eq: (...args: unknown[]) => (calls.push(["eq", args]), builder),
      in: (...args: unknown[]) => (calls.push(["in", args]), builder),
      limit: (...args: unknown[]) => (calls.push(["limit", args]), Promise.resolve(result)),
    };
    const from = vi.fn(() => builder);
    const reader = createAccountWithdrawalReader({
      client: () => ({ from }) as unknown as SupabaseClient,
      ops: { getLatestSubscription: () => Promise.resolve(null) },
      credits: { getBalanceDetail: () => Promise.resolve({ hasAccount: true, balance: 12, paid: 10, bonus: 2 }) },
      databaseActive: () => true,
    });
    expect(await reader.hasUnsettledRefund(USER)).toBe(true);
    expect(from).toHaveBeenCalledWith("payment_refunds");
    expect(calls).toEqual([
      ["select", ["id, payment_orders!inner(user_id)"]],
      ["eq", ["payment_orders.user_id", USER]],
      ["in", ["status", ["requested", "unknown", "failed"]]],
      ["limit", [1]],
    ]);
    result = { data: null, error: { code: "PGRST205" } };
    expect(await reader.hasUnsettledRefund(USER)).toBe(false);
    result = { data: null, error: { code: "XX000" } };
    await expect(reader.hasUnsettledRefund(USER)).rejects.toThrow("payment_refunds select 실패(XX000)");
    expect(await reader.creditBalances(USER)).toEqual({ paid: 10, bonus: 2 });
  });
});
