/**
 * 정책 2026-12 P1 Basic 즉시 중도해지·환불 API 통합 테스트(`GET /api/billing/refund-quote`, `POST /api/billing/cancel-immediate`).
 * 실제 createApp + 라우터, 메모리 저장소(RPC billing_user_terminate_and_refund 흉내), fakeTossClient, 시간 이동 시계. 실제 토스·Supabase 호출 없음.
 */
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { kst } from "../../test-support/billingFixtures";
import { createHarness, TEST_CRON_SECRET, type Harness, type HarnessOptions } from "../../test-support/billingPhase2Harness";
import { computeCycleRefund } from "./basicRefundRules";

const getUserMock = vi.fn();

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ auth: { getUser: getUserMock } })),
}));

let userSeq = 0;
let USERS: Record<string, string> = {};
let ADULT = "";

function nextUsers(): void {
  userSeq += 1;
  const n = String(userSeq).padStart(8, "0");
  USERS = { "tok-adult": `e${n.slice(1)}-0000-4000-8000-000000000021` };
  ADULT = USERS["tok-adult"] ?? "";
}

function auth(token = "tok-adult") {
  return { Authorization: `Bearer ${token}` };
}

let h: Harness;
let consoleOutput: string[];

function captureConsole(): void {
  consoleOutput = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      consoleOutput.push(args.map((arg) => (arg instanceof Error ? `${arg.name}: ${arg.message}` : typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "));
    });
  }
}

function setup(options: HarnessOptions = {}): void {
  h = createHarness({ now: kst("2027-01-15T14:00"), immediateRefund: true, ...options });
  h.store.addUser(ADULT, { trialEndsAt: kst("2027-01-10T10:00"), email: "student@example.com", nickname: "학생" });
}

beforeEach(() => {
  vi.restoreAllMocks();
  captureConsole();
  nextUsers();
  getUserMock.mockReset();
  getUserMock.mockImplementation((token: string) => {
    const id = USERS[token];
    if (!id) return Promise.resolve({ data: { user: null }, error: { message: "invalid" } });
    return Promise.resolve({ data: { user: { id, created_at: kst("2026-11-20T10:00").toISOString(), user_metadata: {} } }, error: null });
  });
  setup();
});

afterEach(() => {
  vi.restoreAllMocks();
});

let authSeq = 0;
async function subscribe(): Promise<void> {
  await request(h.app).post("/api/billing/age-declaration").set(auth()).send({ declaration: "adult_19_plus" });
  const start = await request(h.app)
    .post("/api/billing/checkout/start")
    .set(auth())
    .send({ planId: "basic_monthly", agreeRecurring: true, agreeTermsRefund: true, shownNextBillingDate: "2027-02-15" });
  expect(start.status).toBe(200);
  const { checkoutId, customerKey } = start.body as { checkoutId: string; customerKey: string };
  authSeq += 1;
  const confirmed = await request(h.app).post("/api/billing/checkout/confirm").set(auth()).send({ checkoutId, authKey: `auth-key-IR-${authSeq}`, customerKey });
  expect(confirmed.body.outcome).toBe("succeeded");
}

function sub() {
  const row = h.store.subscriptions().filter((s) => s.userId === ADULT).pop();
  if (!row) throw new Error("구독 없음");
  return row;
}

function order() {
  const row = h.store.orders().find((o) => o.userId === ADULT && o.status !== "failed");
  if (!row) throw new Error("주문 없음");
  return row;
}

const quote = () => request(h.app).get("/api/billing/refund-quote").set(auth());
const cancelImmediate = (idempotencyKey: string) => request(h.app).post("/api/billing/cancel-immediate").set(auth()).send({ idempotencyKey });

describe("플래그 off(기본)", () => {
  it("두 엔드포인트 모두 404 immediate_refund_unavailable, 구독 화면 actions.cancelImmediate false", async () => {
    setup({ immediateRefund: false });
    await subscribe();
    const q = await quote();
    expect(q.status).toBe(404);
    expect(q.body.error.code).toBe("immediate_refund_unavailable");
    const c = await request(h.app).post("/api/billing/cancel-immediate").set(auth()).send({});
    expect(c.status).toBe(404);
    expect(c.body.error.code).toBe("immediate_refund_unavailable");
    const view = await request(h.app).get("/api/billing/subscription").set(auth());
    expect(view.body.actions.cancelImmediate).toBe(false);
    expect(sub().status).toBe("active");
    expect(h.toss.actualCancels).toBe(0);
  });
});

describe("견적(refund-quote)", () => {
  it("구독 화면에 actions.cancelImmediate true, 7일 안·미사용이면 전액(full_unused)", async () => {
    await subscribe();
    const view = await request(h.app).get("/api/billing/subscription").set(auth());
    expect(view.body.actions).toMatchObject({ cancel: true, cancelImmediate: true });

    h.setNow(kst("2027-01-17T09:00"));
    const q = await quote();
    expect(q.status).toBe(200);
    expect(q.body).toMatchObject({
      amount: 27000,
      basis: "full_unused",
      periodEnd: kst("2027-02-16T00:00").toISOString(),
      periodLastDay: "2027-02-15",
      quotedAt: kst("2027-01-17T09:00").toISOString(),
      fullRefundDeadline: kst("2027-01-23T00:00").toISOString(), // 1/15 결제 → 1/16부터 7일째(1/22) 24:00
      refundMethod: "card_cancel",
      card: { company: "현대", numberMasked: "****123*" },
    });
    // 견적은 상태를 바꾸지 않는다.
    expect(sub().status).toBe("active");
    expect(h.store.refunds()).toHaveLength(0);
  });

  it("7일 경계(1/15 결제): 1/22 23:59:59.999 KST 전액 / 1/23 00:00 KST 비례", async () => {
    await subscribe();
    h.setNow(kst("2027-01-22T23:59:59.999"));
    expect((await quote()).body).toMatchObject({ amount: 27000, basis: "full_unused" });
    h.setNow(kst("2027-01-23T00:00"));
    const q = await quote();
    expect(q.body.basis).toBe("prorated");
    const o = order();
    const expected = computeCycleRefund(
      { periodStart: o.periodStart, periodEnd: o.periodEnd, paidAt: o.paidAt, paidAmount: 27000, canceledAmount: 0, firstPaidUseAt: null },
      kst("2027-01-23T00:00"),
    );
    expect(q.body.amount).toBe(expected.amount);
    expect(q.body.remainingSeconds).toBe(expected.remainingSeconds);
  });

  it("그 회차에 Basic 유료 이용이 기록되면 7일 안이어도 비례", async () => {
    await subscribe();
    h.setNow(kst("2027-01-16T10:00"));
    await h.store.basicRefundRepo.recordFirstPaidUse(ADULT, h.now());
    h.setNow(kst("2027-01-20T10:00"));
    const q = await quote();
    expect(q.body.basis).toBe("prorated");
    expect(q.body.amount).toBeLessThan(27000);
    expect(q.body.amount).toBeGreaterThan(0);
  });

  it("구독이 없으면 404 subscription_not_found", async () => {
    const q = await quote();
    expect(q.status).toBe(404);
    expect(q.body.error.code).toBe("subscription_not_found");
  });
});

describe("즉시 중도해지(cancel-immediate)", () => {
  it("한 번의 전이: 권한 종료(refunded·user_refund) + 다음 결제 중단 + 토스 취소 즉시 실행", async () => {
    await subscribe();
    h.setNow(kst("2027-01-17T09:00"));
    const res = await cancelImmediate("ir-key-00000001");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "refunded", amount: 27000, basis: "full_unused", refundStatus: "done", requestedAt: kst("2027-01-17T09:00").toISOString() });
    const s = sub();
    expect(s).toMatchObject({ status: "refunded", cancelSource: "user_refund", nextBillingAt: null });
    expect(s.refundedAt).toEqual(kst("2027-01-17T09:00"));
    expect(h.toss.actualCancels).toBe(1);
    expect(h.toss.calls.cancel[0]?.input).toMatchObject({ cancelAmount: 27000 });
    expect(h.store.refunds()).toHaveLength(1);
    expect(h.store.refunds()[0]).toMatchObject({ status: "done", amount: 27000, entitlementAction: "none" });
    expect(order()).toMatchObject({ status: "canceled", canceledAmount: 27000 });

    const status = await request(h.app).get("/api/billing/status").set(auth());
    expect(status.body).toMatchObject({ entitlement: "expired", canUseAi: false });
    // 해지 취소는 없다(자동갱신 해지와 다른 상태).
    const undo = await request(h.app).post("/api/billing/cancel/undo").set(auth());
    expect(undo.status).toBe(404);
    // 정기결제 tick이 다시 청구하지 않는다.
    h.setNow(kst("2027-02-15T03:00"));
    await request(h.app).post("/internal/billing/tick").set("Authorization", `Bearer ${TEST_CRON_SECRET}`);
    expect(h.toss.actualCharges).toBe(1);
  });

  it("비례 환불: 사용 뒤 접수 시각으로 금액 확정(처리 지연·재요청으로 줄지 않는다)", async () => {
    await subscribe();
    h.setNow(kst("2027-01-16T10:00"));
    await h.store.basicRefundRepo.recordFirstPaidUse(ADULT, h.now());
    h.setNow(kst("2027-01-25T12:00"));
    const o = order();
    const expected = computeCycleRefund(
      { periodStart: o.periodStart, periodEnd: o.periodEnd, paidAt: o.paidAt, paidAmount: 27000, canceledAmount: 0, firstPaidUseAt: kst("2027-01-16T10:00") },
      kst("2027-01-25T12:00"),
    ).amount;
    const first = await cancelImmediate("ir-key-prorated");
    expect(first.body).toMatchObject({ amount: expected, basis: "prorated", refundStatus: "done" });

    h.setNow(kst("2027-02-05T12:00"));
    const replay = await cancelImmediate("ir-key-prorated");
    expect(replay.status).toBe(200);
    expect(replay.body).toMatchObject({ amount: expected, requestedAt: kst("2027-01-25T12:00").toISOString() });
    expect(h.toss.actualCancels).toBe(1);
  });

  it("연타(같은 키 동시 2회) → 환불 1건·토스 취소 1회, 두 응답 같음", async () => {
    await subscribe();
    h.setNow(kst("2027-01-17T09:00"));
    const [a, b] = await Promise.all([cancelImmediate("ir-key-double01"), cancelImmediate("ir-key-double01")]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.body.amount).toBe(27000);
    expect(b.body.amount).toBe(27000);
    expect(a.body.requestedAt).toBe(b.body.requestedAt);
    expect(h.store.refunds()).toHaveLength(1);
    expect(h.store.terminations()).toHaveLength(1);
    expect(h.toss.actualCancels).toBe(1);
  });

  it("다른 키로 다시 눌러도(already) 같은 접수를 돌려주고 환불은 한 번", async () => {
    await subscribe();
    h.setNow(kst("2027-01-17T09:00"));
    const first = await cancelImmediate("ir-key-first-001");
    h.setNow(kst("2027-01-17T09:01"));
    const second = await cancelImmediate("ir-key-second-01");
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({ amount: 27000, requestedAt: first.body.requestedAt as string, refundStatus: "done" });
    expect(h.store.refunds()).toHaveLength(1);
    expect(h.toss.actualCancels).toBe(1);
  });

  it("토스 5xx → 환불 행 unknown(재처리 대상), 권한은 이미 종료, 금액 고정 → 대사가 같은 키로 재전송해 done", async () => {
    await subscribe();
    h.setNow(kst("2027-01-17T09:00"));
    h.toss.queueCancel({ type: "server_error" });
    const res = await cancelImmediate("ir-key-toss5xx1");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "refunded", amount: 27000, refundStatus: "processing" });
    const [refund] = h.store.refunds();
    expect(refund).toMatchObject({ status: "unknown", amount: 27000 });
    expect(sub().status).toBe("refunded");
    expect((await request(h.app).get("/api/billing/status").set(auth())).body.canUseAi).toBe(false);

    // 같은 키 재요청은 토스를 다시 부르지 않고 처리 중으로 답한다.
    const replay = await cancelImmediate("ir-key-toss5xx1");
    expect(replay.body).toMatchObject({ amount: 27000, refundStatus: "processing" });

    h.setNow(kst("2027-01-17T09:15"));
    const tick = await request(h.app).post("/internal/billing/tick").set("Authorization", `Bearer ${TEST_CRON_SECRET}`);
    expect(tick.status).toBe(200);
    expect(h.store.refunds()[0]).toMatchObject({ status: "done", amount: 27000, idempotencyKey: refund?.idempotencyKey });
    expect(h.toss.calls.cancel.every((call) => call.input.idempotencyKey === refund?.idempotencyKey)).toBe(true);
    expect(order()).toMatchObject({ status: "canceled", canceledAmount: 27000 });
  });

  it("토스 확정 거절(4xx) → failed + user_refund_failed 운영 알림, 권한은 종료된 채(attention)", async () => {
    await subscribe();
    h.setNow(kst("2027-01-17T09:00"));
    h.toss.queueCancel({ type: "reject", status: 400, code: "NOT_CANCELABLE_PAYMENT" });
    const res = await cancelImmediate("ir-key-reject01");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ amount: 27000, refundStatus: "attention" });
    expect(h.store.refunds()[0]).toMatchObject({ status: "failed", errorCode: "NOT_CANCELABLE_PAYMENT" });
    expect(sub().status).toBe("refunded");
    expect(consoleOutput.some((line) => line.includes("[billing-alert]") && line.includes("user_refund_failed"))).toBe(true);
  });

  it("자동갱신 해지는 그대로이고 다른 상태다 — 해지 예약 뒤에도 즉시 해지를 고를 수 있다", async () => {
    await subscribe();
    h.setNow(kst("2027-01-17T09:00"));
    const scheduled = await request(h.app).post("/api/billing/cancel").set(auth());
    expect(scheduled.status).toBe(200);
    expect(scheduled.body.status).toBe("cancel_scheduled");
    expect(sub()).toMatchObject({ status: "cancel_scheduled", cancelSource: "user" });
    expect(h.toss.actualCancels).toBe(0);
    const view = await request(h.app).get("/api/billing/subscription").set(auth());
    expect(view.body.actions).toMatchObject({ undoCancel: true, cancelImmediate: true });

    const res = await cancelImmediate("ir-key-after-sch");
    expect(res.body).toMatchObject({ status: "refunded", amount: 27000 });
    expect(sub()).toMatchObject({ status: "refunded", cancelSource: "user_refund" });
    const after = await request(h.app).get("/api/billing/subscription").set(auth());
    expect(after.body.actions).toMatchObject({ undoCancel: false, cancelImmediate: false, cancel: false });
  });

  it("이미 일부 환불된 회차는 미환불액까지만(상한)", async () => {
    await subscribe();
    h.store.patchOrder(order().id, { canceledAmount: 20000, status: "partial_canceled" });
    h.setNow(kst("2027-01-17T09:00"));
    expect((await quote()).body.amount).toBe(7000);
    const res = await cancelImmediate("ir-key-capped01");
    expect(res.body.amount).toBe(7000);
    expect(order()).toMatchObject({ status: "canceled", canceledAmount: 27000 });
  });

  const cancelWith = (idempotencyKey: string, expected: { expectedAmount?: number; expectedBasis?: string }) =>
    request(h.app).post("/api/billing/cancel-immediate").set(auth()).send({ idempotencyKey, ...expected });

  it("작은 차이(10분 안 비례 감소)는 409 없이 접수 시각 금액으로 확정", async () => {
    await subscribe();
    h.setNow(kst("2027-01-16T10:00"));
    await h.store.basicRefundRepo.recordFirstPaidUse(ADULT, h.now());
    h.setNow(kst("2027-01-25T12:00"));
    const shown = (await quote()).body as { amount: number; basis: string };
    h.setNow(kst("2027-01-25T12:09:59"));
    const o = order();
    const committed = computeCycleRefund(
      { periodStart: o.periodStart, periodEnd: o.periodEnd, paidAt: o.paidAt, paidAmount: 27000, canceledAmount: 0, firstPaidUseAt: kst("2027-01-16T10:00") },
      kst("2027-01-25T12:09:59"),
    ).amount;
    expect(committed).toBeLessThan(shown.amount);
    const res = await cancelWith("ir-key-drift-ok1", { expectedAmount: shown.amount, expectedBasis: shown.basis });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "refunded", amount: committed, basis: "prorated", requestedAt: kst("2027-01-25T12:09:59").toISOString() });
    expect(h.toss.calls.cancel[0]?.input).toMatchObject({ cancelAmount: committed });
  });

  it("회차 10분어치를 넘게 줄면 409 quote_changed + 새 견적, 해지·환불·토스 호출 없음 → 새 견적으로 다시 신청하면 확정", async () => {
    await subscribe();
    h.setNow(kst("2027-01-16T10:00"));
    await h.store.basicRefundRepo.recordFirstPaidUse(ADULT, h.now());
    h.setNow(kst("2027-01-25T12:00"));
    const shown = (await quote()).body as { amount: number; basis: string };
    const o = order();
    const cycleSeconds = Math.floor((o.periodEnd.getTime() - o.periodStart.getTime()) / 1000);
    const tolerance = Math.ceil((27000 * 600) / cycleSeconds);
    // 사용자가 확인 화면을 오래 열어 둔 뒤 신청 — 허용 차이를 넘게 줄었다.
    h.setNow(kst("2027-01-27T12:00"));
    const changed = await cancelWith("ir-key-changed01", { expectedAmount: shown.amount, expectedBasis: shown.basis });
    expect(changed.status).toBe(409);
    expect(changed.body.error.code).toBe("quote_changed");
    const fresh = changed.body.error.details.quote as { amount: number; basis: string; quotedAt: string };
    expect(fresh.amount).toBeLessThan(shown.amount - tolerance);
    expect(fresh).toMatchObject({ basis: "prorated", quotedAt: kst("2027-01-27T12:00").toISOString() });
    expect(sub().status).toBe("active");
    expect(h.store.refunds()).toHaveLength(0);
    expect(h.store.terminations()).toHaveLength(0);
    expect(h.toss.actualCancels).toBe(0);

    const ok = await cancelWith("ir-key-changed01", { expectedAmount: fresh.amount, expectedBasis: fresh.basis });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ status: "refunded", amount: fresh.amount, requestedAt: kst("2027-01-27T12:00").toISOString() });

    // 이미 해지된 뒤의 재요청은 비교하지 않고 저장된 접수를 돌려준다(옛 견적이어도).
    h.setNow(kst("2027-01-28T12:00"));
    const replay = await cancelWith("ir-key-changed01", { expectedAmount: shown.amount, expectedBasis: "full_unused" });
    expect(replay.status).toBe(200);
    expect(replay.body).toMatchObject({ amount: fresh.amount });
    expect(h.toss.actualCancels).toBe(1);
  });

  it("근거가 바뀌면(전액 → 비례) 금액 차이와 상관없이 409 quote_changed", async () => {
    await subscribe();
    h.setNow(kst("2027-01-17T09:00"));
    const shown = (await quote()).body as { amount: number; basis: string };
    expect(shown).toMatchObject({ amount: 27000, basis: "full_unused" });
    // 확인 화면을 연 사이 첫 유료 이용이 기록됐다.
    await h.store.basicRefundRepo.recordFirstPaidUse(ADULT, h.now());
    h.setNow(kst("2027-01-17T09:01"));
    const flipped = await cancelWith("ir-key-flip0001", { expectedAmount: shown.amount, expectedBasis: shown.basis });
    expect(flipped.status).toBe(409);
    expect(flipped.body.error.code).toBe("quote_changed");
    expect(flipped.body.error.details.quote).toMatchObject({ basis: "prorated" });
    expect(sub().status).toBe("active");
    expect(h.toss.actualCancels).toBe(0);
  });

  it("금액이 늘어난 경우·expectedBasis만 맞는 경우는 접수(사용자에게 불리하지 않다)", async () => {
    await subscribe();
    h.setNow(kst("2027-01-17T09:00"));
    const res = await cancelWith("ir-key-higher01", { expectedAmount: 20000, expectedBasis: "full_unused" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ amount: 27000, basis: "full_unused" });
  });

  it("expectedAmount가 같으면 그대로 접수, 형식이 틀리면(음수·소수·모르는 근거) 400", async () => {
    await subscribe();
    h.setNow(kst("2027-01-17T09:00"));
    const bad = await request(h.app).post("/api/billing/cancel-immediate").set(auth()).send({ idempotencyKey: "ir-key-expect01", expectedAmount: -1 });
    expect(bad.status).toBe(400);
    const badBasis = await request(h.app).post("/api/billing/cancel-immediate").set(auth()).send({ idempotencyKey: "ir-key-expect01", expectedBasis: "half" });
    expect(badBasis.status).toBe(400);
    const frac = await request(h.app).post("/api/billing/cancel-immediate").set(auth()).send({ idempotencyKey: "ir-key-expect01", expectedAmount: 1.5 });
    expect(frac.status).toBe(400);
    const res = await request(h.app).post("/api/billing/cancel-immediate").set(auth()).send({ idempotencyKey: "ir-key-expect01", expectedAmount: 27000 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ amount: 27000, basis: "full_unused" });
  });

  it("본문 키가 없거나 형식이 틀리면 400, 구독 상태는 그대로", async () => {
    await subscribe();
    const bad = await request(h.app).post("/api/billing/cancel-immediate").set(auth()).send({ idempotencyKey: "short" });
    expect(bad.status).toBe(400);
    expect(sub().status).toBe("active");
  });
});

describe("회차별 첫 유료 이용 기록(정책 §2.1)", () => {
  it("토스 Basic이면 checkAiAccess가 basicUse를 붙이고, 체험·만료는 붙이지 않는다", async () => {
    const user = { id: ADULT, email: null, createdAt: kst("2026-11-20T10:00").toISOString() };
    expect(await h.deps.entitlement.checkAiAccess(user)).toEqual({ allowed: false, reason: "trial_ended", message: expect.any(String) as string });
    await subscribe();
    expect(await h.deps.entitlement.checkAiAccess(user)).toEqual({ allowed: true, basicUse: { userId: ADULT } });
  });

  it("기록은 지금 회차 주문에 처음 한 번만", async () => {
    await subscribe();
    h.setNow(kst("2027-01-16T10:00"));
    expect(await h.store.basicRefundRepo.recordFirstPaidUse(ADULT, h.now())).toMatchObject({ recorded: true });
    h.setNow(kst("2027-01-18T10:00"));
    expect(await h.store.basicRefundRepo.recordFirstPaidUse(ADULT, h.now())).toMatchObject({ recorded: false });
    expect(order().firstPaidUseAt).toEqual(kst("2027-01-16T10:00"));
  });
});

describe("정책 2026-12 P1b — 환불 신청 뒤 탈퇴(약관 v1.2 제11조 3항)", () => {
  it("미확정 환불이 있어도 철회(=계정 삭제)할 수 있고, 다음 tick이 회원 없이 환불을 끝낸다", async () => {
    const { createApp } = await import("../../app");
    const { FakeLLMAdapter } = await import("../../infrastructure/ai/fake-adapter");
    const { FakeConsentRepository } = await import("../../test-support/fakeConsentRepository");
    const { createOverseasStorageWithdrawalService } = await import("../account/overseasStorageWithdrawalService");

    await subscribe();
    h.setNow(kst("2027-01-17T09:00"));
    h.toss.queueCancel({ type: "server_error" });
    expect((await cancelImmediate("ir-key-withdraw1")).body).toMatchObject({ refundStatus: "processing" });
    const [refund] = h.store.refunds();
    expect(refund?.status).toBe("unknown");

    // 결제 상태는 메모리 저장소에서 읽는다(운영 리더와 같은 규칙: 회원 주문의 requested·unknown·failed 환불).
    const unsettled = (userId: string) => {
      const mine = new Set(h.store.orders().filter((o) => o.userId === userId).map((o) => o.id));
      return h.store.refunds().some((r) => mine.has(r.paymentOrderId) && ["requested", "unknown", "failed"].includes(r.status));
    };
    const deleteUser = vi.fn((userId: string) => {
      h.store.deleteUser(userId);
      return Promise.resolve();
    });
    const storageWithdrawal = createOverseasStorageWithdrawalService({
      reader: {
        hasUnsettledRefund: (userId) => Promise.resolve(unsettled(userId)),
        latestSubscription: async (userId) => {
          const s = await h.store.opsRepo.getLatestSubscription(userId);
          return s ? { id: s.id, provider: s.provider, status: s.status, currentPeriodEnd: s.currentPeriodEnd } : null;
        },
        inflightOrderSubscriptionId: async (userId) => (await h.store.repo.findInflightOrder(userId))?.subscriptionId ?? null,
        hasInflightCreditOrder: () => Promise.resolve(false),
        creditBalances: () => Promise.resolve({ paid: 0, bonus: 0 }),
      },
      consent: new FakeConsentRepository(h.now),
      deleteUser,
      clock: h.now,
    });
    const app = createApp(new FakeLLMAdapter(), undefined, { billing: h.deps, account: { storageWithdrawal } });

    const preview = await request(app).get("/api/account/overseas-storage-withdrawal/preview").set(auth());
    expect(preview.body).toMatchObject({ allowed: true, blocker: null, notices: [{ code: "refund_in_progress" }] });
    const withdrawn = await request(app).post("/api/account/overseas-storage-withdrawal").set(auth()).send({ idempotencyKey: "withdraw-ir-0001" });
    expect(withdrawn.status).toBe(204);
    expect(deleteUser).toHaveBeenCalledWith(ADULT);
    expect(h.store.orders().every((o) => o.userId === null)).toBe(true);

    h.setNow(kst("2027-01-17T09:15"));
    const tick = await request(h.app).post("/internal/billing/tick").set("Authorization", `Bearer ${TEST_CRON_SECRET}`);
    expect(tick.status).toBe(200);
    expect(h.store.refunds()[0]).toMatchObject({ status: "done", amount: 27000, idempotencyKey: refund?.idempotencyKey });
    expect(h.store.orders()[0]).toMatchObject({ status: "canceled", canceledAmount: 27000, userId: null });
    expect(consoleOutput.join("\n")).not.toContain("job_failed");
  });
});
