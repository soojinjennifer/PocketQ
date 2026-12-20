/**
 * 정책 2026-12 P1b — 해외 서버 저장 동의 철회(=계정 삭제). 서비스 단위 + 실제 `createApp` 라우트 통합(supertest).
 * 결제 상태 읽기·삭제는 가짜로, 동의 기록은 메모리 `FakeConsentRepository`로 바꾼다. 실제 Supabase 호출 없음.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountWithdrawalReader, WithdrawalSubscriptionSnapshot } from "../../infrastructure/persistence/accountWithdrawalRepository";
import { FakeConsentRepository } from "../../test-support/fakeConsentRepository";
import { FakeCreditStore } from "../../test-support/fakeCreditStore";

const getUserMock = vi.fn();
vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ auth: { getUser: getUserMock } })),
}));

const { createApp } = await import("../../app");
const { FakeLLMAdapter } = await import("../../infrastructure/ai/fake-adapter");
const { createAccountWithdrawalReader } = await import("../../infrastructure/persistence/accountWithdrawalRepository");
const { createOverseasStorageWithdrawalService, PRIVACY_OFFICER_EMAIL, WITHDRAWAL_MESSAGES, WITHDRAWAL_NOTICE_MESSAGES } = await import("./overseasStorageWithdrawalService");

// 요청 제한(rateLimiter)은 사용자별 전역 카운터라 테스트마다 다른 회원으로 부른다.
let userSeq = 0;
let USER = "withdraw-user-0";
const AUTH = { Authorization: "Bearer valid-token" };
const NOW = new Date("2027-01-10T03:00:00.000Z");
const LATER = new Date("2027-02-01T00:00:00.000Z");
const EARLIER = new Date("2027-01-01T00:00:00.000Z");

interface ReaderState {
  refund: boolean;
  sub: WithdrawalSubscriptionSnapshot | null;
  /** 처리 중 주문이 걸린 구독 id. */
  inflight: string | null;
  /** 승인 중 크레딧 충전 주문(C2 D-6). */
  creditInflight: boolean;
  paid: number;
  bonus: number;
  fail: boolean;
  /** 결제창만 열린 pending 충전 주문 수. 있으면 reader에 closePendingCreditOrders를 붙인다. */
  pendingCredit?: number;
  /** pending을 닫는 사이 승인이 시작된 경우(닫은 뒤 승인 중으로 보임). */
  raceToConfirming?: boolean;
  closeFails?: boolean;
  closed?: number;
}

function fakeReader(state: ReaderState): AccountWithdrawalReader {
  const guard = <T>(value: T): Promise<T> => (state.fail ? Promise.reject(new Error("db down")) : Promise.resolve(value));
  return {
    hasUnsettledRefund: () => guard(state.refund),
    latestSubscription: () => guard(state.sub),
    inflightOrderSubscriptionId: () => guard(state.inflight),
    hasInflightCreditOrder: () => guard(state.creditInflight),
    creditBalances: () => guard({ paid: state.paid, bonus: state.bonus }),
    ...(state.pendingCredit !== undefined
      ? {
          closePendingCreditOrders: () => {
            if (state.raceToConfirming) state.creditInflight = true;
            if (state.closeFails) return Promise.reject(new Error("db down"));
            state.closed = state.pendingCredit ?? 0;
            return Promise.resolve(state.closed);
          },
        }
      : {}),
  };
}

function world(overrides: Partial<ReaderState> = {}) {
  const state: ReaderState = { refund: false, sub: null, inflight: null, creditInflight: false, paid: 0, bonus: 0, fail: false, ...overrides };
  const consent = new FakeConsentRepository(() => NOW);
  const deleteUser = vi.fn<(userId: string) => Promise<void>>(() => Promise.resolve());
  const service = createOverseasStorageWithdrawalService({ reader: fakeReader(state), consent, deleteUser, clock: () => NOW });
  const app = createApp(new FakeLLMAdapter(), undefined, { account: { storageWithdrawal: service } });
  return { state, consent, deleteUser, service, app };
}

const toss = (status: WithdrawalSubscriptionSnapshot["status"], end: Date | null): WithdrawalSubscriptionSnapshot => ({ id: "sub-toss", provider: "toss", status, currentPeriodEnd: end });
const apple = (status: WithdrawalSubscriptionSnapshot["status"], end: Date | null): WithdrawalSubscriptionSnapshot => ({ id: "sub-apple", provider: "apple", status, currentPeriodEnd: end });
const NOTICE = {
  refund: { code: "refund_in_progress", message: WITHDRAWAL_NOTICE_MESSAGES.refund_in_progress },
  credits: { code: "paid_credits_remaining", message: WITHDRAWAL_NOTICE_MESSAGES.paid_credits_remaining },
} as const;
type Expected = { paidCredits: number; bonusCredits: number; basicPeriodEnd: string | null };
const NONE: Expected = { paidCredits: 0, bonusCredits: 0, basicPeriodEnd: null };

beforeEach(() => {
  userSeq += 1;
  USER = `withdraw-user-${userSeq}`;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  getUserMock.mockReset();
  getUserMock.mockResolvedValue({ data: { user: { id: USER, user_metadata: { grade: "M2" } } }, error: null });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("preview — 막힘 3종·안내·남은 이용(약관 v1.2 제11조 3항)", () => {
  const LATER_ISO = LATER.toISOString();
  const cases: [string, Partial<ReaderState>, string | null, readonly { code: string; message: string }[], Expected][] = [
    ["토스 active 기간 남음", { sub: toss("active", LATER) }, "toss_paid_period", [], { ...NONE, basicPeriodEnd: LATER_ISO }],
    ["토스 cancel_scheduled 기간 남음", { sub: toss("cancel_scheduled", LATER) }, "toss_paid_period", [], { ...NONE, basicPeriodEnd: LATER_ISO }],
    ["토스 past_due 기간 남음", { sub: toss("past_due", LATER) }, "toss_paid_period", [], { ...NONE, basicPeriodEnd: LATER_ISO }],
    ["Apple active 기간 남음", { sub: apple("active", LATER) }, "apple_subscription", [], { ...NONE, basicPeriodEnd: LATER_ISO }],
    ["Apple cancel_scheduled 기간 남음", { sub: apple("cancel_scheduled", LATER) }, "apple_subscription", [], { ...NONE, basicPeriodEnd: LATER_ISO }],
    ["첫 결제 처리 중(incomplete + 그 구독의 pending·unknown 주문)", { sub: toss("incomplete", null), inflight: "sub-toss" }, "payment_in_progress", [], NONE],
    ["크레딧 충전 승인 중(C2 D-6)", { creditInflight: true }, "credit_payment_in_progress", [], NONE],
    ["크레딧 충전 승인 중 + 토스 기간 남음 → 충전 막힘이 먼저", { creditInflight: true, sub: toss("active", LATER) }, "credit_payment_in_progress", [], { ...NONE, basicPeriodEnd: LATER_ISO }],
    ["incomplete지만 처리 중 주문 없음 → 허용", { sub: toss("incomplete", null) }, null, [], NONE],
    ["다른 구독의 처리 중 주문 → 첫 결제 막힘 아님", { sub: toss("incomplete", null), inflight: "sub-other" }, null, [], NONE],
    ["환불 진행 → 허용 + 안내", { refund: true }, null, [NOTICE.refund], NONE],
    ["환불 진행 + 토스 기간 남음 → 기간이 막힘, 환불은 안내", { refund: true, sub: toss("active", LATER) }, "toss_paid_period", [NOTICE.refund], { ...NONE, basicPeriodEnd: LATER_ISO }],
    ["유상 크레딧 남음 → 허용 + 안내", { paid: 30, bonus: 5 }, null, [NOTICE.credits], { paidCredits: 30, bonusCredits: 5, basicPeriodEnd: null }],
    ["환불 진행 + 유상 크레딧 → 안내 두 개", { refund: true, paid: 1 }, null, [NOTICE.refund, NOTICE.credits], { ...NONE, paidCredits: 1 }],
    ["무상(보너스) 크레딧만 → 허용, 안내 없음", { bonus: 7 }, null, [], { ...NONE, bonusCredits: 7 }],
    ["토스 기간 끝남 → 허용", { sub: toss("active", EARLIER) }, null, [], NONE],
    ["토스 refunded → 허용", { sub: toss("refunded", LATER) }, null, [], NONE],
    ["Apple past_due → 허용", { sub: apple("past_due", LATER) }, null, [], NONE],
    ["결제 기록 없음 → 허용", {}, null, [], NONE],
  ];
  it.each(cases)("%s", async (_label, state, blocker, notices, remaining) => {
    const w = world(state);
    const res = await request(w.app).get("/api/account/overseas-storage-withdrawal/preview").set(AUTH);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      allowed: blocker === null,
      blocker,
      message: WITHDRAWAL_MESSAGES[(blocker ?? "allowed") as keyof typeof WITHDRAWAL_MESSAGES],
      notices,
      remaining,
    });
    expect(w.deleteUser).not.toHaveBeenCalled();
    expect(w.consent.events).toHaveLength(0);
  });

  it("문구: '구독 관리'·'유상 크레딧', 크레딧 환불은 개인정보처리방침의 보호책임자 이메일", async () => {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const policy = readFileSync(fileURLToPath(new URL("../../../../web/public/privacy-v1.1.html", import.meta.url)), "utf8");
    expect(policy).toContain(`이메일: ${PRIVACY_OFFICER_EMAIL}`);
    expect(WITHDRAWAL_NOTICE_MESSAGES.paid_credits_remaining).toContain(PRIVACY_OFFICER_EMAIL);
    expect(WITHDRAWAL_NOTICE_MESSAGES.paid_credits_remaining).toContain("유상 크레딧");
    expect(WITHDRAWAL_MESSAGES.toss_paid_period).toContain("구독 관리");
    const all = [...Object.values(WITHDRAWAL_MESSAGES), ...Object.values(WITHDRAWAL_NOTICE_MESSAGES)].join("\n");
    expect(all).not.toContain("결제 관리");
    expect(all).not.toContain("유료 크레딧");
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
    ["toss_paid_period", { sub: toss("active", LATER) }],
    ["apple_subscription", { sub: apple("active", LATER) }],
    ["payment_in_progress", { sub: toss("incomplete", null), inflight: "sub-toss" }],
    ["credit_payment_in_progress", { creditInflight: true }],
  ] as const)("막힘 %s → 409 withdrawal_blocked, 기록 0·삭제 0", async (reason, state) => {
    const w = world(state);
    const res = await post(w.app);
    expect(res.status).toBe(409);
    expect(res.body.error).toEqual({ code: "withdrawal_blocked", message: WITHDRAWAL_MESSAGES[reason], details: { reason } });
    expect(w.deleteUser).not.toHaveBeenCalled();
    expect(w.consent.events).toHaveLength(0);
  });

  it.each([
    ["환불 진행", { refund: true }],
    ["유상 크레딧 남음", { paid: 30 }],
  ] as const)("%s는 막지 않는다 → 204", async (_label, state) => {
    const w = world(state);
    expect((await post(w.app)).status).toBe(204);
    expect(w.deleteUser).toHaveBeenCalledTimes(1);
  });

  it("결제창만 열린 pending 충전 주문은 막지 않는다 → 닫고 204(2026-12-20 오너 결정)", async () => {
    const w = world({ pendingCredit: 2 });
    expect((await post(w.app)).status).toBe(204);
    expect(w.state.closed).toBe(2);
    expect(w.deleteUser).toHaveBeenCalledTimes(1);
  });

  it("pending을 닫는 사이 승인이 시작됐으면 → 409 credit_payment_in_progress, 삭제 0", async () => {
    const w = world({ pendingCredit: 1, raceToConfirming: true });
    const res = await post(w.app);
    expect(res.status).toBe(409);
    expect(res.body.error.details).toEqual({ reason: "credit_payment_in_progress" });
    expect(w.deleteUser).not.toHaveBeenCalled();
  });

  it("pending 닫기가 실패해도 탈퇴는 진행(탈퇴 뒤 confirm은 본인 주문이 아니라 404, tick이 30분 뒤 만료)", async () => {
    const w = world({ pendingCredit: 1, closeFails: true });
    expect((await post(w.app)).status).toBe(204);
    expect(w.deleteUser).toHaveBeenCalledTimes(1);
  });

  it("pending 닫기가 실패해도 승인 경합 재확인은 한다: 그 사이 confirming이 됐으면 409, 지우지 않는다", async () => {
    const w = world({ pendingCredit: 1, closeFails: true, raceToConfirming: true });
    const res = await post(w.app);
    expect(res.status).toBe(409);
    expect(res.body.error.details).toEqual({ reason: "credit_payment_in_progress" });
    expect(w.deleteUser).not.toHaveBeenCalled();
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
  it("closePendingCreditOrders: 그 회원의 pending만 failed(ACCOUNT_WITHDRAWN), confirming·다른 회원은 그대로 / DB 비활성이면 0", async () => {
    const store = new FakeCreditStore();
    store.nowMs = () => NOW.getTime();
    const base = {
      packId: "credit_10000",
      tossMode: "test" as const,
      pricingVersion: "cpp10-wpc100",
      termsVersion: "terms-v1.2",
      refundPolicyVersion: "refund-v1",
      shownAmount: 10000,
      shownCredits: 100,
      shownCreditsPerProblem: 10,
      ageDeclaration: "adult_19_plus" as const,
      guardianConsentId: null,
      consentedAt: NOW,
    };
    await store.createOrder({ ...base, userId: USER, orderId: `cr_${"1".repeat(32)}` });
    await store.createOrder({ ...base, userId: "other-user", orderId: `cr_${"3".repeat(32)}` });
    const reader = createAccountWithdrawalReader({
      credits: { getBalanceDetail: () => Promise.resolve({ hasAccount: false, balance: 0, paid: 0, bonus: 0 }) },
      creditOrders: store,
      creditOrderDatabaseActive: () => true,
      databaseActive: () => false,
    });
    expect(await reader.closePendingCreditOrders?.(USER)).toBe(1);
    expect(store.orders.find((o) => o.userId === USER)).toMatchObject({ status: "failed", failureCode: "ACCOUNT_WITHDRAWN" });
    expect(store.orders.find((o) => o.userId === "other-user")?.status).toBe("pending");
    await store.createOrder({ ...base, userId: USER, orderId: `cr_${"2".repeat(32)}` });
    await store.beginConfirm(`cr_${"2".repeat(32)}`);
    expect(await reader.closePendingCreditOrders?.(USER)).toBe(0);
    expect(await reader.hasInflightCreditOrder(USER)).toBe(true);

    const inactive = createAccountWithdrawalReader({ creditOrders: store, creditOrderDatabaseActive: () => false, databaseActive: () => false });
    expect(await inactive.closePendingCreditOrders?.("other-user")).toBe(0);
  });

  it("결제 DB 비활성이면 Supabase를 부르지 않고 없음", async () => {
    const from = vi.fn();
    const ops = { getLatestSubscription: vi.fn() };
    const reader = createAccountWithdrawalReader({
      client: () => ({ from }) as unknown as SupabaseClient,
      ops,
      checkout: { findInflightOrder: vi.fn() },
      credits: { getBalanceDetail: () => Promise.resolve({ hasAccount: false, balance: 0, paid: 0, bonus: 0 }) },
      databaseActive: () => false,
    });
    expect(await reader.hasUnsettledRefund(USER)).toBe(false);
    expect(await reader.inflightOrderSubscriptionId(USER)).toBeNull();
    expect(await reader.latestSubscription(USER)).toBeNull();
    expect(await reader.hasInflightCreditOrder(USER)).toBe(false);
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
      checkout: {
        findInflightOrder: () =>
          Promise.resolve({
            id: "o1",
            orderId: "pq_test_0001",
            userId: USER,
            subscriptionId: "sub-1",
            kind: "initial",
            periodStart: NOW,
            periodEnd: LATER,
            amount: 27000,
            orderName: null,
            status: "pending",
            createdAt: NOW,
          }),
      },
      credits: { getBalanceDetail: () => Promise.resolve({ hasAccount: true, balance: 12, paid: 10, bonus: 2 }) },
      databaseActive: () => true,
    });
    expect(await reader.inflightOrderSubscriptionId(USER)).toBe("sub-1");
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

describe("요청 제한(QA LOW 2)", () => {
  interface Layer {
    handle?: { stack?: Layer[] };
    route?: { path: string; methods: Record<string, boolean>; stack: { name?: string }[] };
  }
  function names(stack: readonly Layer[], method: string, path: string): string[] | null {
    for (const layer of stack) {
      if (layer.route?.path === path && layer.route.methods[method]) return layer.route.stack.map((l) => l.name ?? "");
      const nested = layer.handle?.stack ? names(layer.handle.stack, method, path) : null;
      if (nested) return nested;
    }
    return null;
  }

  it.each([
    ["get", "/account/overseas-storage-withdrawal/preview"],
    ["post", "/account/overseas-storage-withdrawal"],
  ])("%s %s: authenticate 뒤에 rateLimiter", (method, path) => {
    const app = world().app as unknown as { router?: { stack?: Layer[] } };
    const chain = names(app.router?.stack ?? [], method, path) ?? [];
    expect(chain.slice(0, 2)).toEqual(["authenticate", "rateLimiter"]);
  });
});
