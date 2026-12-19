/**
 * 결제 Phase 3-1 API 통합 테스트(계획 §7.2 ①~⑫ + 관리·내역·카드 변경·내부/관리자 인증).
 * 실제 createApp + 실제 라우터, 메모리 저장소(3단계 RPC 흉내), fakeTossClient, 시간 이동 시계. 실제 토스·Supabase 호출 없음.
 */
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { kst } from "../../test-support/billingFixtures";
import {
  createHarness,
  TEST_ADMIN_TOKEN,
  TEST_CRON_SECRET,
  TEST_SECRET_KEY,
  type Harness,
  type HarnessOptions,
} from "../../test-support/billingPhase2Harness";
import { FAKE_BILLING_KEY_PREFIX } from "../../infrastructure/payments/toss/fakeTossClient";

const getUserMock = vi.fn();

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ auth: { getUser: getUserMock } })),
}));

let userSeq = 0;
let USERS: Record<string, string> = {};
let ADULT = "";
let MINOR = "";
let ADMIN = "";

function nextUsers(): void {
  userSeq += 1;
  const n = String(userSeq).padStart(8, "0");
  USERS = {
    "tok-adult": `a${n.slice(1)}-0000-4000-8000-000000000011`,
    "tok-minor": `b${n.slice(1)}-0000-4000-8000-000000000012`,
    "tok-admin": `c${n.slice(1)}-0000-4000-8000-000000000013`,
    "tok-apple": `d${n.slice(1)}-0000-4000-8000-000000000014`,
  };
  ADULT = USERS["tok-adult"] ?? "";
  MINOR = USERS["tok-minor"] ?? "";
  ADMIN = USERS["tok-admin"] ?? "";
}

function auth(token: string) {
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
  h = createHarness({ now: kst("2027-01-15T14:00"), adminUserIds: [ADMIN], ...options });
  for (const id of Object.values(USERS)) h.store.addUser(id, { trialEndsAt: kst("2027-01-10T10:00"), email: "student@example.com", nickname: "학생" });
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
function newAuthKey(): string {
  authSeq += 1;
  return `auth-key-P3-RAW-${authSeq}`;
}

async function subscribe(token = "tok-adult", declaration: "adult_19_plus" | "minor_under_19" = "adult_19_plus") {
  await request(h.app).post("/api/billing/age-declaration").set(auth(token)).send({ declaration });
  const start = await request(h.app)
    .post("/api/billing/checkout/start")
    .set(auth(token))
    .send({ planId: "basic_monthly", agreeRecurring: true, agreeTermsRefund: true, shownNextBillingDate: "2027-02-15" });
  expect(start.status).toBe(200);
  const { checkoutId, customerKey } = start.body as { checkoutId: string; customerKey: string };
  const confirmed = await request(h.app).post("/api/billing/checkout/confirm").set(auth(token)).send({ checkoutId, authKey: newAuthKey(), customerKey });
  expect(confirmed.body.outcome).toBe("succeeded");
  return { customerKey };
}

async function tick(secret: string | null = TEST_CRON_SECRET) {
  const req = request(h.app).post("/internal/billing/tick");
  if (secret !== null) req.set("Authorization", `Bearer ${secret}`);
  return req;
}

function sub(userId = ADULT) {
  const row = h.store.subscriptions().find((s) => s.userId === userId && s.status !== "expired") ?? h.store.subscriptions().filter((s) => s.userId === userId).pop();
  if (!row) throw new Error("구독 없음");
  return row;
}

async function getSubscription(token = "tok-adult") {
  return request(h.app).get("/api/billing/subscription").set(auth(token));
}

async function status(token = "tok-adult") {
  return request(h.app).get("/api/billing/status").set(auth(token));
}

describe("정책 2026-12 P1b — 탈퇴 회원(user_id null) 행이 정기 작업을 멈추지 않는다", () => {
  it("갱신 대상이어도 청구하지 않고 건너뜀 + 운영 알림, tick 200 / 갱신 미리보기는 user withdrawn", async () => {
    await subscribe();
    // 결제 세션 고착 정리 대상도 함께 남긴다(세션 user_id도 null이 된다).
    const session = h.store.sessions()[0];
    if (session) h.store.patchSession(session.id, { status: "confirming", updatedAt: kst("2027-01-15T14:00") });
    h.store.deleteUser(ADULT);
    h.setNow(kst("2027-02-15T03:00"));
    const due = await tick();
    expect(due.status).toBe(200);
    expect(due.body.renewals).toMatchObject({ due: 1, charged: 0, skipped: 1 });
    expect(h.toss.actualCharges).toBe(1);
    expect(h.store.orders()).toHaveLength(1);
    expect(consoleOutput.some((line) => line.includes("renewal_withdrawn_member"))).toBe(true);
    const preview = await request(h.app)
      .get("/internal/billing/renewal-preview?from=2027-02-14&to=2027-02-16")
      .set("Authorization", `Bearer ${TEST_CRON_SECRET}`);
    expect(preview.status).toBe(200);
    expect(JSON.stringify(preview.body)).toContain('"user":"withdrawn"');
  });
});

describe("① 다음 달 갱신 — 03:00 전 청구 0, 03:00 청구 1, 기간 연속", () => {
  it("1/15 14:00 구독 → 2/15 02:59 tick 0회 → 03:00 tick 1회 → 같은 날 재실행 0회", async () => {
    await subscribe();
    expect(h.toss.actualCharges).toBe(1);
    const first = sub();
    expect(first.currentPeriodEnd).toEqual(kst("2027-02-16T00:00"));

    h.setNow(kst("2027-02-15T02:59"));
    const early = await tick();
    expect(early.status).toBe(200);
    expect(early.body.renewals).toMatchObject({ due: 0, charged: 0 });
    expect(h.toss.actualCharges).toBe(1);

    h.setNow(kst("2027-02-15T03:00"));
    const due = await tick();
    expect(due.body).toMatchObject({ ran: true, leaseHeld: false, renewals: { due: 1, charged: 1, failed: 0, dryRun: false, enabled: true } });
    expect(h.toss.actualCharges).toBe(2);
    const renewed = sub();
    expect(renewed.status).toBe("active");
    expect(renewed.currentPeriodStart).toEqual(kst("2027-02-16T00:00"));
    expect(renewed.currentPeriodEnd).toEqual(kst("2027-03-16T00:00"));
    expect(renewed.nextBillingAt).toEqual(kst("2027-03-15T00:00"));
    expect(renewed.billingAnchorDay).toBe(15);
    const renewal = h.store.orders().find((o) => o.kind === "renewal");
    expect(renewal?.status).toBe("paid");
    expect(renewal?.orderId).toBe(`pq_n_${first.id.replace(/-/g, "")}_20270216`);
    expect(h.toss.calls.charge.at(-1)?.idempotencyKey).toBe(renewal?.orderId);
    expect(renewal?.receiptUrl).toBe("https://dashboard.tosspayments.com/receipt/fake");

    h.setNow(kst("2027-02-15T03:10"));
    await tick();
    expect(h.toss.actualCharges).toBe(2);

    const view = await getSubscription();
    expect(view.body).toMatchObject({
      provider: "toss",
      status: "active",
      nextBillingDate: "2027-03-15",
      currentPeriodLastDay: "2027-03-15",
      usableUntilDate: null,
      cancelScheduled: false,
      actions: { cancel: true, undoCancel: false, changeCard: true, retry: false, manageInAppStore: false },
    });
    expect(h.store.leases()[0]).toMatchObject({ holder: null, lockedUntil: null });
  });
});

describe("② 월말·윤년", () => {
  it("1/31 → 2/28 → 3/31 갱신(기간 끝 3/1 → 4/1 → 5/1)", async () => {
    h.setNow(kst("2027-01-31T09:00"));
    await subscribe();
    expect(sub().currentPeriodEnd).toEqual(kst("2027-03-01T00:00"));
    h.setNow(kst("2027-02-28T03:00"));
    await tick();
    expect(sub().currentPeriodEnd).toEqual(kst("2027-04-01T00:00"));
    h.setNow(kst("2027-03-31T03:00"));
    await tick();
    expect(sub().currentPeriodEnd).toEqual(kst("2027-05-01T00:00"));
    expect(h.toss.actualCharges).toBe(3);
    const payments = await request(h.app).get("/api/billing/payments").set(auth("tok-adult"));
    expect((payments.body.items as { periodLastDay: string }[]).map((i) => i.periodLastDay)).toEqual(["2027-04-30", "2027-03-31", "2027-02-28"]);
  });

  it("윤년 2028-01-31 → 2/29 결제", async () => {
    h.setNow(kst("2028-01-31T09:00"));
    await subscribe();
    h.setNow(kst("2028-02-29T03:00"));
    await tick();
    expect(sub().currentPeriodStart).toEqual(kst("2028-03-01T00:00"));
    expect(sub().currentPeriodEnd).toEqual(kst("2028-04-01T00:00"));
  });
});

describe("③ 결제일 01:00 해지 → 03:00 청구 0 → 다음 날 00:00 만료", () => {
  it("해지 예약·멱등·8B 데이터·만료", async () => {
    await subscribe();
    const before = await getSubscription();
    expect(before.body.currentPeriodLastDay).toBe("2027-02-15");

    h.setNow(kst("2027-02-15T01:00"));
    const canceled = await request(h.app).post("/api/billing/cancel").set(auth("tok-adult"));
    expect(canceled.status).toBe(200);
    expect(canceled.body).toEqual({
      status: "cancel_scheduled",
      usableUntilDate: "2027-02-15",
      message: "2월 15일까지 이용할 수 있고, 이후 결제는 진행되지 않아요.",
    });
    expect((await request(h.app).post("/api/billing/cancel").set(auth("tok-adult"))).body).toEqual(canceled.body);

    const view = await getSubscription();
    expect(view.body).toMatchObject({ status: "cancel_scheduled", cancelScheduled: true, canUndoCancel: true, usableUntilDate: "2027-02-15", nextBillingDate: null });

    h.setNow(kst("2027-02-15T03:00"));
    await tick();
    expect(h.toss.actualCharges).toBe(1);
    expect((await status()).body.canUseAi).toBe(true);

    h.setNow(kst("2027-02-16T00:00"));
    const swept = await tick();
    expect(swept.body.expired).toBe(1);
    expect(h.store.subscriptions()[0]?.status).toBe("expired");
    const expiredStatus = (await status()).body;
    expect(expiredStatus.canUseAi).toBe(false);
    // V-5: 해지 후 만료 — 사유별 문구(배너·402와 같다), 구독 관리 화면도 같은 문구(V-5b).
    expect(expiredStatus).toMatchObject({ expiredReason: "canceled", notice: { kind: "expired", message: "Basic 구독 기간이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요." } });
    expect((await getSubscription()).body).toMatchObject({ status: "expired", notice: "Basic 구독 기간이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요." });
    expect((await request(h.app).post("/api/billing/cancel").set(auth("tok-adult"))).status).toBe(404);
  });
});

describe("④ 갱신 거절 → past_due → 24:00까지 이용 → 만료 → 새 카드 재구독(새 기준일)", () => {
  it("자동 재시도 없음, 지연 만료로 start가 막히지 않음", async () => {
    await subscribe();
    h.setNow(kst("2027-02-15T03:00"));
    h.toss.queueCharge({ type: "decline", code: "REJECT_CARD_COMPANY", message: "카드사에서 거절했어요." });
    const t = await tick();
    expect(t.body.renewals).toMatchObject({ failed: 1, charged: 0 });
    expect(sub().status).toBe("past_due");
    const view = await getSubscription();
    expect(view.body).toMatchObject({ status: "past_due", usableUntilDate: "2027-02-15", pastDue: { message: "카드사에서 거절했어요." }, actions: { retry: true, changeCard: true, cancel: true } });

    // 자동 재시도 없음
    h.setNow(kst("2027-02-15T10:00"));
    await tick();
    expect(h.toss.calls.charge).toHaveLength(2);

    h.setNow(kst("2027-02-15T23:59"));
    expect((await status()).body.canUseAi).toBe(true);
    h.setNow(kst("2027-02-16T00:00"));
    const lapsed = (await status()).body;
    expect(lapsed.canUseAi).toBe(false);
    // V-5: 갱신 실패로 끝남 — 결제 실패 문구(만료 처리 전 past_due·처리 후 expired 모두).
    const failed = "결제가 완료되지 않아 Basic 이용이 멈췄어요. 카드를 확인해 주세요.";
    expect(lapsed).toMatchObject({ expiredReason: "payment_failed", notice: { kind: "expired", message: failed } });
    expect((await getSubscription()).body).toMatchObject({ status: "expired", notice: failed });
    expect((await status()).body.expiredReason).toBe("payment_failed");

    // tick 없이도 start가 지연 만료로 통과한다(G6)
    h.setNow(kst("2027-02-20T11:00"));
    const start = await request(h.app)
      .post("/api/billing/checkout/start")
      .set(auth("tok-adult"))
      .send({ planId: "basic_monthly", agreeRecurring: true, agreeTermsRefund: true, shownNextBillingDate: "2027-03-20" });
    expect(start.status).toBe(200);
    const { checkoutId, customerKey } = start.body as { checkoutId: string; customerKey: string };
    const confirmed = await request(h.app).post("/api/billing/checkout/confirm").set(auth("tok-adult")).send({ checkoutId, authKey: newAuthKey(), customerKey });
    expect(confirmed.body.outcome).toBe("succeeded");
    const fresh = h.store.subscriptions().find((s) => s.status === "active");
    expect(fresh?.billingAnchorDay).toBe(20);
    expect(fresh?.currentPeriodEnd).toEqual(kst("2027-03-21T00:00"));
    expect(h.store.subscriptions().filter((s) => s.status === "expired")).toHaveLength(1);
  });
});

describe("⑤ past_due 재결제 성공 → 기준일 유지·기간 연속(G2 회귀)", () => {
  it("실패한 갱신 주문과 같은 period_start의 retry 주문이 들어가고 기간이 이어진다", async () => {
    await subscribe();
    h.setNow(kst("2027-02-15T03:00"));
    h.toss.queueCharge({ type: "decline" });
    await tick();
    h.setNow(kst("2027-02-15T10:00"));
    const retried = await request(h.app).post("/api/billing/retry").set(auth("tok-adult")).send({ agreeRecurring: true, agreeTermsRefund: true });
    expect(retried.status).toBe(200);
    expect(retried.body).toMatchObject({ outcome: "succeeded", subscription: { nextBillingDate: "2027-03-15" } });
    const renewed = sub();
    expect(renewed).toMatchObject({ status: "active", billingAnchorDay: 15, currentPeriodStart: kst("2027-02-16T00:00"), currentPeriodEnd: kst("2027-03-16T00:00") });
    const samePeriod = h.store.orders().filter((o) => o.periodStart.getTime() === kst("2027-02-16T00:00").getTime());
    expect(samePeriod.map((o) => `${o.kind}:${o.status}`).sort()).toEqual(["renewal:failed", "retry:paid"]);
    expect(h.toss.actualCharges).toBe(2);
    // 기간이 끝난 뒤 past_due 재결제는 409(새로 구독)
  });

  it("정책 2026-12 P1b(QA LOW 6): 동의와 함께 보낸 past_due 재결제는 consent_events paid_subscription 1건(step retry_past_due), IP·UA 저장 0", async () => {
    await subscribe();
    expect(h.consent.events).toHaveLength(1);
    h.setNow(kst("2027-02-15T03:00"));
    h.toss.queueCharge({ type: "decline" });
    await tick();
    expect(sub().status).toBe("past_due");
    h.setNow(kst("2027-02-15T10:00"));
    const retried = await request(h.app)
      .post("/api/billing/retry")
      .set(auth("tok-adult"))
      .set("User-Agent", "SecretBrowser/9.9")
      .send({ agreeRecurring: true, agreeTermsRefund: true });
    expect(retried.body.outcome).toBe("succeeded");
    const consents = h.store.consents();
    expect(consents).toHaveLength(2);
    expect(consents.every((c) => c.ip === null && c.userAgent === null)).toBe(true);
    const last = consents[consents.length - 1];
    expect(h.consent.events.map((e) => [e.consentType, e.subjectUserId, e.idempotencyKey])).toEqual(
      consents.map((c) => ["paid_subscription", ADULT, `paid:${c.id}`]),
    );
    expect(h.consent.events[1]?.scope).toEqual({ subscriptionConsentId: last?.id, shownAmount: 27000, interval: "month", provider: "toss" });

    // 기록 실패해도 재결제는 진행하고 step으로 경로를 남긴다.
    h.setNow(kst("2027-03-15T03:00"));
    h.toss.queueCharge({ type: "decline" });
    await tick();
    h.setNow(kst("2027-03-15T10:00"));
    vi.spyOn(h.consent, "insertEvents").mockRejectedValueOnce(new Error("db down"));
    const again = await request(h.app).post("/api/billing/retry").set(auth("tok-adult")).send({ agreeRecurring: true, agreeTermsRefund: true });
    expect(again.body.outcome).toBe("succeeded");
    expect(consoleOutput.some((line) => line.includes("consent_record_failed") && line.includes("retry_past_due"))).toBe(true);
  });

  it("past_due인데 기간이 끝났으면 재결제 대신 만료(지연 만료) → 409 conflict", async () => {
    await subscribe();
    h.setNow(kst("2027-02-15T03:00"));
    h.toss.queueCharge({ type: "decline" });
    await tick();
    h.setNow(kst("2027-02-16T01:00"));
    const retried = await request(h.app).post("/api/billing/retry").set(auth("tok-adult")).send({ agreeRecurring: true, agreeTermsRefund: true });
    expect(retried.status).toBe(409);
    expect(sub().status).toBe("expired");
  });
});

describe("⑥ 결제일 23:55 해지 취소 → due_now 즉시 갱신", () => {
  it("renewalAttempted true, 다음 결제일 3/15", async () => {
    await subscribe();
    h.setNow(kst("2027-02-14T10:00"));
    await request(h.app).post("/api/billing/cancel").set(auth("tok-adult"));
    h.setNow(kst("2027-02-15T03:00"));
    await tick();
    expect(h.toss.actualCharges).toBe(1);
    h.setNow(kst("2027-02-15T23:55"));
    const undo = await request(h.app).post("/api/billing/cancel/undo").set(auth("tok-adult"));
    expect(undo.status).toBe(200);
    expect(undo.body).toEqual({ status: "active", nextBillingDate: "2027-03-15", renewalAttempted: true });
    expect(h.toss.actualCharges).toBe(2);
    expect(sub().currentPeriodEnd).toEqual(kst("2027-03-16T00:00"));
  });

  it("결제일 전 해지 취소는 즉시 갱신하지 않는다 / 해지 예약 아님 409 / 기간 끝 뒤 409", async () => {
    await subscribe();
    expect((await request(h.app).post("/api/billing/cancel/undo").set(auth("tok-adult"))).body.error.code).toBe("cancel_not_scheduled");
    await request(h.app).post("/api/billing/cancel").set(auth("tok-adult"));
    const undo = await request(h.app).post("/api/billing/cancel/undo").set(auth("tok-adult"));
    expect(undo.body).toEqual({ status: "active", nextBillingDate: "2027-02-15", renewalAttempted: false });
    await request(h.app).post("/api/billing/cancel").set(auth("tok-adult"));
    h.setNow(kst("2027-02-16T00:00"));
    const late = await request(h.app).post("/api/billing/cancel/undo").set(auth("tok-adult"));
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe("period_ended");
  });

  it("past_due에서 해지(DQ-5) → 해지 취소하면 past_due로 돌아간다(자동 청구 재개 없음)", async () => {
    await subscribe();
    h.setNow(kst("2027-02-15T03:00"));
    h.toss.queueCharge({ type: "decline" });
    await tick();
    h.setNow(kst("2027-02-15T05:00"));
    expect((await request(h.app).post("/api/billing/cancel").set(auth("tok-adult"))).status).toBe(200);
    const undo = await request(h.app).post("/api/billing/cancel/undo").set(auth("tok-adult"));
    expect(undo.body).toEqual({ status: "past_due", nextBillingDate: null, renewalAttempted: false });
    expect(h.toss.calls.charge).toHaveLength(2);
  });
});

describe("⑦ 보호자 철회 뒤 해지 취소 403, 잡 청구 0(G11)", () => {
  it("미성년 구독 → 철회(cancel_scheduled) → undo 403 → 결제일 tick 청구 0", async () => {
    await request(h.app).post("/api/billing/age-declaration").set(auth("tok-minor")).send({ declaration: "minor_under_19" });
    await request(h.app).post("/api/billing/guardian-consents").set(auth("tok-minor")).send({ guardianName: "김보호", relation: "mother", email: "guardian@example.com" });
    const token = h.notifier.lastConsentToken();
    expect((await request(h.app).post(`/api/guardian-consents/${token}/decision`).send({ decision: "approve", guardianNameConfirm: "김보호" })).status).toBe(200);
    await subscribe("tok-minor", "minor_under_19");
    const revokeToken = h.notifier.lastRevokeToken();
    expect((await request(h.app).post(`/api/guardian-consents/${revokeToken}/revoke`)).status).toBe(200);
    expect(sub(MINOR).status).toBe("cancel_scheduled");
    const view = await getSubscription("tok-minor");
    expect(view.body.guardian).toMatchObject({ status: "revoked", nameMasked: "김*호" });

    const undo = await request(h.app).post("/api/billing/cancel/undo").set(auth("tok-minor"));
    expect(undo.status).toBe(403);
    expect(undo.body.error.code).toBe("guardian_consent_required");
    h.setNow(kst("2027-02-15T03:00"));
    await tick();
    expect(h.toss.actualCharges).toBe(1);
  });
});

describe("⑧ tick 동시 실행 → 청구 1", () => {
  it("lease로 하나만 진행하고 다른 하나는 leaseHeld", async () => {
    await subscribe();
    h.setNow(kst("2027-02-15T03:00"));
    const hold = h.toss.holdCharges();
    const pending = Promise.all([tick(), tick()]);
    await new Promise((resolve) => setTimeout(resolve, 30));
    hold.release();
    const [a, b] = await pending;
    const bodies = [a.body, b.body] as { ran: boolean; leaseHeld: boolean }[];
    expect(bodies.filter((x) => x.leaseHeld)).toHaveLength(1);
    expect(bodies.filter((x) => x.ran)).toHaveLength(1);
    expect(h.toss.actualCharges).toBe(2);
    // 다음 tick은 다시 잡을 수 있다(lease 해제)
    expect((await tick()).body.ran).toBe(true);
  });

  it("lease를 잡은 채 죽으면 TTL(10분) 뒤 다음 tick이 다시 잡는다", async () => {
    await subscribe();
    expect(await h.store.opsRepo.tryAcquireLease("billing_tick", "dead-worker", 600)).toBe(true);
    expect((await tick()).body).toMatchObject({ ran: false, leaseHeld: true });
    h.setNow(new Date(h.now().getTime() + 11 * 60 * 1000));
    expect((await tick()).body.ran).toBe(true);
  });
});

describe("⑨ 저장소 k번째 호출 예외 주입 → 재실행 뒤 이중 청구 0·고착 0(R4)", () => {
  const methods = [
    "listDueRenewals",
    "claimRenewal",
    "getOrder",
    "insertAttempt",
    "markOrderUnknown",
    "applyPaidOrder",
    "recordPaymentDetails",
    "markRenewalFailed",
    "releaseLease",
    "tryAcquireLease",
  ];
  /** 토스 호출 직전(주문 생성 뒤)에 실패하는 메서드. */
  const PRE_CHARGE_FAILURES = new Set(["getOrder", "insertAttempt"]);
  const scenarios = [
    { name: "success", behavior: { type: "success" } as const, charged: true },
    { name: "decline", behavior: { type: "decline" } as const, charged: false },
    { name: "timeout_after_charge", behavior: { type: "timeout_after_charge" } as const, charged: true },
  ];
  for (const scenario of scenarios) {
    for (const method of methods) {
      it(`${scenario.name} × ${method}`, async () => {
        await subscribe();
        h.setNow(kst("2027-02-15T03:00"));
        h.toss.queueCharge(scenario.behavior);
        h.store.inject(method, 1);
        await tick();
        h.store.clearInjections();
        for (const minutes of [10, 20, 30, 40]) {
          h.setNow(new Date(kst("2027-02-15T03:00").getTime() + minutes * 60 * 1000));
          await tick();
        }
        const renewals = h.toss.actualCharges - 1;
        expect(renewals).toBeLessThanOrEqual(1);
        expect(h.store.orders().filter((o) => o.status === "pending" || o.status === "unknown")).toHaveLength(0);
        expect(h.store.leases().every((l) => l.lockedUntil === null || l.lockedUntil.getTime() > h.now().getTime())).toBe(true);
        const final = sub();
        if (PRE_CHARGE_FAILURES.has(method)) {
          // 주문을 만든 뒤 토스 호출 전에 우리 쪽이 실패했다 → 청구 0. 5분 뒤 대사가 NOT_FOUND로 실패 확정 → past_due + 운영 알림.
          // DQ-8(시스템 원인 자동 재시도 없음, 알림만) 결정대로다.
          expect(renewals).toBe(0);
          expect(final.status).toBe("past_due");
          expect(consoleOutput.join("\n")).toContain('"kind":"renewal_system_failure"');
        } else if (scenario.charged) {
          expect(renewals).toBe(1);
          expect(final.status).toBe("active");
          expect(final.currentPeriodEnd).toEqual(kst("2027-03-16T00:00"));
        } else {
          expect(renewals).toBe(0);
          expect(final.status).toBe("past_due");
        }
      });
    }
  }
});

describe("⑩ (a) 실패로 확정된 첫 결제가 토스에서는 승인 → 복구(G3)", () => {
  it("5분 넘게 멈춘 confirm: 다른 요청이 실패로 확정 → 원 요청 승인 → 복구 RPC로 active", async () => {
    await request(h.app).post("/api/billing/age-declaration").set(auth("tok-adult")).send({ declaration: "adult_19_plus" });
    const start = await request(h.app)
      .post("/api/billing/checkout/start")
      .set(auth("tok-adult"))
      .send({ planId: "basic_monthly", agreeRecurring: true, agreeTermsRefund: true, shownNextBillingDate: "2027-02-15" });
    const { checkoutId, customerKey } = start.body as { checkoutId: string; customerKey: string };
    const hold = h.toss.holdCharges();
    const confirming = request(h.app).post("/api/billing/checkout/confirm").set(auth("tok-adult")).send({ checkoutId, authKey: newAuthKey(), customerKey });
    const result = confirming.then((r) => r);
    for (let i = 0; i < 50 && h.toss.calls.charge.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    h.setNow(new Date(h.now().getTime() + 6 * 60 * 1000));
    await request(h.app).get("/api/billing/checkout-preview").set(auth("tok-adult"));
    expect(h.store.orders()[0]?.status).toBe("failed");
    hold.release();
    const res = await result;
    expect(res.body.outcome).toBe("succeeded");
    expect(h.store.orders()[0]?.status).toBe("paid");
    expect(sub().status).toBe("active");
  });

  it("복구 RPC가 실패해도 대사(recheck_until)가 다음 tick에 복구한다", async () => {
    await request(h.app).post("/api/billing/age-declaration").set(auth("tok-adult")).send({ declaration: "adult_19_plus" });
    const start = await request(h.app)
      .post("/api/billing/checkout/start")
      .set(auth("tok-adult"))
      .send({ planId: "basic_monthly", agreeRecurring: true, agreeTermsRefund: true, shownNextBillingDate: "2027-02-15" });
    const { checkoutId, customerKey } = start.body as { checkoutId: string; customerKey: string };
    const hold = h.toss.holdCharges();
    const result = request(h.app).post("/api/billing/checkout/confirm").set(auth("tok-adult")).send({ checkoutId, authKey: newAuthKey(), customerKey }).then((r) => r);
    for (let i = 0; i < 50 && h.toss.calls.charge.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    h.setNow(new Date(h.now().getTime() + 6 * 60 * 1000));
    await request(h.app).get("/api/billing/checkout-preview").set(auth("tok-adult"));
    h.store.inject("applyPaidOrder", 1);
    hold.release();
    expect((await result).status).toBe(500);
    expect(h.store.orders()[0]?.status).toBe("failed");
    const t = await tick();
    expect(t.body.reconcile.fixed).toBeGreaterThanOrEqual(1);
    expect(h.store.orders()[0]?.status).toBe("paid");
    expect(sub().status).toBe("active");
    expect(h.toss.actualCharges).toBe(1);
    const session = h.store.sessions().find((s) => s.id === checkoutId);
    expect(session?.status).toBe("succeeded");
  });
});

describe("⑪ (b) 결제 반영 뒤 세션 갱신 실패 → 재방문 succeeded(G4)", () => {
  it("500 뒤 같은 authKey 재확인은 토스 호출 없이 succeeded", async () => {
    await request(h.app).post("/api/billing/age-declaration").set(auth("tok-adult")).send({ declaration: "adult_19_plus" });
    const start = await request(h.app)
      .post("/api/billing/checkout/start")
      .set(auth("tok-adult"))
      .send({ planId: "basic_monthly", agreeRecurring: true, agreeTermsRefund: true, shownNextBillingDate: "2027-02-15" });
    const { checkoutId, customerKey } = start.body as { checkoutId: string; customerKey: string };
    const authKey = newAuthKey();
    h.store.inject("updateSessionsForOrder", 1);
    const failed = await request(h.app).post("/api/billing/checkout/confirm").set(auth("tok-adult")).send({ checkoutId, authKey, customerKey });
    expect(failed.status).toBe(500);
    expect(sub().status).toBe("active");
    const callsBefore = h.toss.calls.issue.length + h.toss.calls.charge.length + h.toss.calls.lookup.length;
    const again = await request(h.app).post("/api/billing/checkout/confirm").set(auth("tok-adult")).send({ checkoutId, authKey, customerKey });
    expect(again.body).toMatchObject({ outcome: "succeeded", subscription: { nextBillingDate: "2027-02-15" } });
    expect(h.toss.calls.issue.length + h.toss.calls.charge.length + h.toss.calls.lookup.length).toBe(callsBefore);
  });

  it("세션이 processing에 남아도 대사가 주문 결과로 고친다", async () => {
    await subscribe();
    const session = h.store.sessions()[0];
    h.store.patchSession(session?.id ?? "", { status: "processing", result: { outcome: "processing" }, updatedAt: h.now() });
    h.setNow(new Date(h.now().getTime() + 3 * 60 * 1000));
    await tick();
    expect(h.store.sessions()[0]?.status).toBe("succeeded");
  });
});

describe("G5 authKey 일회용·고아 빌링키", () => {
  it("카드 저장 실패 → 토스 빌링키 삭제 1회 → 같은 authKey 재시도는 '다시 등록' 안내(auth_failed)", async () => {
    await request(h.app).post("/api/billing/age-declaration").set(auth("tok-adult")).send({ declaration: "adult_19_plus" });
    const start = await request(h.app)
      .post("/api/billing/checkout/start")
      .set(auth("tok-adult"))
      .send({ planId: "basic_monthly", agreeRecurring: true, agreeTermsRefund: true, shownNextBillingDate: "2027-02-15" });
    const { checkoutId, customerKey } = start.body as { checkoutId: string; customerKey: string };
    const authKey = newAuthKey();
    h.store.inject("insertBillingMethod", 1);
    expect((await request(h.app).post("/api/billing/checkout/confirm").set(auth("tok-adult")).send({ checkoutId, authKey, customerKey })).status).toBe(500);
    expect(h.toss.calls.deleteBillingKey).toHaveLength(1);
    expect(h.store.sessions()[0]?.status).toBe("started");
    const retried = await request(h.app).post("/api/billing/checkout/confirm").set(auth("tok-adult")).send({ checkoutId, authKey, customerKey });
    expect(retried.body).toMatchObject({ outcome: "auth_failed", failure: { message: "카드 등록이 완료되지 않았어요. 카드를 다시 등록해 주세요." } });
    expect(h.toss.actualCharges).toBe(0);
  });
});

describe("카드 변경(8E/8F)", () => {
  async function startChange(token = "tok-adult") {
    const res = await request(h.app).post("/api/billing/card/change/start").set(auth(token));
    return res;
  }

  it("성공 → 이전 카드 replaced, 다음 갱신은 새 카드로, 같은 authKey 재방문 토스 0회", async () => {
    await subscribe();
    const started = await startChange();
    expect(started.status).toBe(200);
    const { changeId, customerKey, successUrl } = started.body as { changeId: string; customerKey: string; successUrl: string };
    expect(successUrl).toBe(`https://pocketq.test/billing/card/success?changeId=${changeId}`);
    const authKey = newAuthKey();
    h.toss.queueIssue({ type: "success", cardCompany: "신한", cardNumber: "12345678****9876" });
    const confirmed = await request(h.app).post("/api/billing/card/change/confirm").set(auth("tok-adult")).send({ changeId, authKey, customerKey });
    expect(confirmed.body).toEqual({ outcome: "succeeded", card: { company: "신한", numberMasked: "****9876" } });
    expect(h.store.methods().map((m) => m.status)).toEqual(["replaced", "active"]);
    const issued = h.toss.calls.issue.length;
    const again = await request(h.app).post("/api/billing/card/change/confirm").set(auth("tok-adult")).send({ changeId, authKey, customerKey });
    expect(again.body).toEqual(confirmed.body);
    expect(h.toss.calls.issue).toHaveLength(issued);
    expect((await getSubscription()).body.card).toEqual({ company: "신한", numberMasked: "****9876" });

    h.setNow(kst("2027-02-15T03:00"));
    await tick();
    expect(h.toss.calls.charge.at(-1)?.billingKey).toBe(`${FAKE_BILLING_KEY_PREFIX}2`);
  });

  it("새 카드 발급 응답에 최상위 cardCompany가 없고 card.issuerCode '61'이면 '현대'로 저장·표시", async () => {
    await subscribe();
    const started = await startChange();
    const { changeId, customerKey } = started.body as { changeId: string; customerKey: string };
    h.toss.queueIssue({ type: "success", issuerCode: "61", cardNumber: "98765432****941*" });
    const confirmed = await request(h.app).post("/api/billing/card/change/confirm").set(auth("tok-adult")).send({ changeId, authKey: newAuthKey(), customerKey });
    expect(confirmed.body).toEqual({ outcome: "succeeded", card: { company: "현대", numberMasked: "****941*" } });
    const active = h.store.methods().find((m) => m.status === "active");
    expect(active?.cardCompany).toBe("현대");
    expect(active?.cardNumberMasked).toBe("****941*");
    expect((await getSubscription()).body.card).toEqual({ company: "현대", numberMasked: "****941*" });
  });

  it("카드 교체 RPC 실패 → 세션 processing → 같은 authKey 재방문이 재발급 없이 교체", async () => {
    await subscribe();
    const { changeId, customerKey } = (await startChange()).body as { changeId: string; customerKey: string };
    const authKey = newAuthKey();
    h.store.inject("replaceCard", 1);
    expect((await request(h.app).post("/api/billing/card/change/confirm").set(auth("tok-adult")).send({ changeId, authKey, customerKey })).status).toBe(500);
    expect(h.store.sessions().find((s) => s.id === changeId)?.status).toBe("processing");
    const again = await request(h.app).post("/api/billing/card/change/confirm").set(auth("tok-adult")).send({ changeId, authKey, customerKey });
    expect(again.body.outcome).toBe("succeeded");
    expect(h.toss.calls.issue).toHaveLength(2);
  });

  it("카드 저장 실패 → 빌링키 삭제, 세션 started, 같은 authKey 재시도는 다시 등록 안내", async () => {
    await subscribe();
    const { changeId, customerKey } = (await startChange()).body as { changeId: string; customerKey: string };
    const authKey = newAuthKey();
    h.store.inject("insertDetachedBillingMethod", 1);
    expect((await request(h.app).post("/api/billing/card/change/confirm").set(auth("tok-adult")).send({ changeId, authKey, customerKey })).status).toBe(500);
    expect(h.toss.calls.deleteBillingKey).toHaveLength(1);
    expect(h.store.sessions().find((s) => s.id === changeId)?.status).toBe("started");
    const again = await request(h.app).post("/api/billing/card/change/confirm").set(auth("tok-adult")).send({ changeId, authKey, customerKey });
    expect(again.body).toMatchObject({ outcome: "auth_failed", failure: { message: "카드 등록이 완료되지 않았어요. 카드를 다시 등록해 주세요." } });
    expect(h.store.methods().filter((m) => m.status === "active")).toHaveLength(1);
  });

  it("구독 없음 404 / 다른 사람 세션 409 / customerKey 불일치 403 / 진행 중 주문 409 / 결제 env 닫힘 403", async () => {
    expect((await startChange()).status).toBe(404);
    await subscribe();
    const { changeId, customerKey } = (await startChange()).body as { changeId: string; customerKey: string };
    expect((await request(h.app).post("/api/billing/card/change/confirm").set(auth("tok-minor")).send({ changeId, authKey: "x", customerKey })).status).toBe(409);
    expect((await request(h.app).post("/api/billing/card/change/confirm").set(auth("tok-adult")).send({ changeId, authKey: "y", customerKey: "99999999-9999-4999-8999-999999999999" })).status).toBe(403);

    setup({ config: { ok: false, reason: "switch_off" } });
    const closed = await startChange();
    expect(closed.status).toBe(403);
    expect(closed.body.error.code).toBe("billing_unavailable");
  });
});

describe("결제내역(DQ-10 실패 표시, DN-3 마지막 이용일, 커서)", () => {
  it("성공·실패 행, periodLastDay, limit=1 페이지 넘김", async () => {
    await subscribe();
    h.setNow(kst("2027-02-15T03:00"));
    h.toss.queueCharge({ type: "decline", message: "한도 초과" });
    await tick();
    const page1 = await request(h.app).get("/api/billing/payments?limit=1").set(auth("tok-adult"));
    expect(page1.status).toBe(200);
    expect(page1.body.items).toHaveLength(1);
    expect(page1.body.items[0]).toMatchObject({
      kind: "renewal",
      status: "failed",
      statusLabel: "결제 실패",
      receiptUrl: null,
      periodStartDate: "2027-02-16",
      periodLastDay: "2027-03-15",
      amount: 27000,
    });
    expect(page1.body.nextCursor).toEqual(expect.any(String));
    const page2 = await request(h.app).get(`/api/billing/payments?limit=1&cursor=${encodeURIComponent(page1.body.nextCursor as string)}`).set(auth("tok-adult"));
    expect(page2.body.items[0]).toMatchObject({
      kind: "initial",
      status: "paid",
      statusLabel: "완료",
      paidDate: "2027-01-15",
      periodStartDate: "2027-01-15",
      periodLastDay: "2027-02-15",
      receiptUrl: "https://dashboard.tosspayments.com/receipt/fake",
    });
    expect(page2.body.nextCursor).toBeNull();
    expect((await request(h.app).get("/api/billing/payments?cursor=bad!").set(auth("tok-adult"))).status).toBe(400);
    expect((await request(h.app).get("/api/billing/payments?limit=99").set(auth("tok-adult"))).status).toBe(400);
  });

  it("구독 이력 없음 → 관리 조회는 빈 상태, 결제 닫힘이어도 내역·관리는 동작", async () => {
    setup({ checkoutSettings: null });
    const view = await getSubscription();
    expect(view.status).toBe(200);
    expect(view.body).toMatchObject({ provider: null, status: null, currentPeriodLastDay: null, recentPayments: [] });
    expect((await request(h.app).get("/api/billing/payments").set(auth("tok-adult"))).body).toEqual({ items: [], nextCursor: null });
  });
});

describe("정기 작업 스위치·인증", () => {
  it("CRON_SECRET 없음 → 503, 틀림 → 401, 토스 0회", async () => {
    expect((await tick(null)).status).toBe(401);
    expect((await tick("wrong-secret")).status).toBe(401);
    setup({ access: { cronSecret: "", adminToken: "", adminUserIds: [] } });
    const closed = await tick(TEST_CRON_SECRET);
    expect(closed.status).toBe(503);
    expect(closed.body.error.code).toBe("internal_unavailable");
    expect(h.tossFactoryCalls()).toBe(0);
  });

  it("BILLING_RENEWALS_ENABLED 닫힘 → 대사·만료만, 청구 0", async () => {
    setup({ renewalsEnabled: false });
    await subscribe();
    h.setNow(kst("2027-02-15T03:00"));
    const t = await tick();
    expect(t.body.renewals).toMatchObject({ enabled: false, due: 0 });
    expect(h.toss.actualCharges).toBe(1);
  });

  it("DB renewals_enabled=false / dry-run → 청구 0, dry-run은 대상 수만", async () => {
    await subscribe();
    h.setNow(kst("2027-02-15T03:00"));
    h.store.setOpsSettings({ renewalsEnabled: false, renewalDryRun: false });
    expect((await tick()).body.renewals).toMatchObject({ enabled: false });
    h.store.setOpsSettings({ renewalsEnabled: true, renewalDryRun: true });
    expect((await tick()).body.renewals).toMatchObject({ enabled: true, dryRun: true, due: 1, charged: 0 });
    h.store.setOpsSettings(null);
    expect((await tick()).body.renewals).toMatchObject({ enabled: false });
    expect(h.toss.actualCharges).toBe(1);
  });

  it("run-renewals·reconcile 부분 실행 경로", async () => {
    await subscribe();
    h.setNow(kst("2027-02-15T03:00"));
    const reconcile = await request(h.app).post("/internal/billing/reconcile").set("Authorization", `Bearer ${TEST_CRON_SECRET}`);
    expect(reconcile.body).toMatchObject({ ran: true, renewals: null, expired: null });
    const renew = await request(h.app).post("/internal/billing/run-renewals").set("Authorization", `Bearer ${TEST_CRON_SECRET}`);
    expect(renew.body).toMatchObject({ ran: true, reconcile: null, renewals: { charged: 1 } });
  });

  it("갱신을 놓친 active 구독은 기간 끝에 만료 + [billing-alert] renewal_missed", async () => {
    setup({ renewalsEnabled: false });
    await subscribe();
    h.setNow(kst("2027-02-16T00:10"));
    expect((await tick()).body.expired).toBe(1);
    expect(consoleOutput.join("\n")).toContain('[billing-alert] {"kind":"renewal_missed"');
  });
});

describe("⑫ 관리자 수동 환불(DQ-6)", () => {
  async function refund(body: Record<string, unknown>, headers: Record<string, string> = { "X-Admin-Token": TEST_ADMIN_TOKEN, ...auth("tok-admin") }) {
    return request(h.app).post("/admin/billing/refund").set(headers).send(body);
  }

  it("인증: 토큰 없음·틀림 401, 허용 목록 밖 403, 닫힘 401", async () => {
    await subscribe();
    const orderId = h.store.orders()[0]?.orderId ?? "";
    const body = { orderId, reason: "테스트", entitlementAction: "revoke_now", idempotencyKey: "refund-key-0001" };
    expect((await refund(body, auth("tok-admin"))).status).toBe(401);
    expect((await refund(body, { "X-Admin-Token": "wrong", ...auth("tok-admin") })).status).toBe(401);
    const notAdmin = await refund(body, { "X-Admin-Token": TEST_ADMIN_TOKEN, ...auth("tok-adult") });
    expect(notAdmin.status).toBe(403);
    expect(notAdmin.body.error.code).toBe("admin_unauthorized");
    setup({ adminUserIds: [] });
    expect((await refund(body)).status).toBe(401);
    expect(h.toss.calls.cancel).toHaveLength(0);
  });

  it("응답 유실 → 조회로 done 확정, 같은 키 재요청은 재취소 0, revoke_now → refunded", async () => {
    await subscribe();
    const orderId = h.store.orders()[0]?.orderId ?? "";
    h.toss.queueCancel({ type: "timeout_after_cancel" });
    const body = { orderId, reason: "청약 철회", entitlementAction: "revoke_now", idempotencyKey: "refund-key-0002" };
    const res = await refund(body);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "done", canceledAmount: 27000, orderStatus: "canceled", subscriptionStatus: "refunded" });
    expect(h.toss.actualCancels).toBe(1);
    const again = await refund(body);
    expect(again.body).toMatchObject({ status: "done", refundId: res.body.refundId });
    expect(h.toss.calls.cancel).toHaveLength(1);
    const refundedStatus = (await status()).body;
    expect(refundedStatus.canUseAi).toBe(false);
    // V-5: 환불 — 배너·구독 관리(3-3 D6과 같은 문구).
    const refundedMessage = "환불이 처리되어 Basic 이용이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요.";
    expect(refundedStatus).toMatchObject({ expiredReason: "refunded", notice: { kind: "expired", message: refundedMessage } });
    expect((await getSubscription()).body).toMatchObject({ status: "refunded", notice: refundedMessage });
    const payments = await request(h.app).get("/api/billing/payments").set(auth("tok-adult"));
    expect(payments.body.items[0]).toMatchObject({ status: "refunded", statusLabel: "환불" });
    expect(consoleOutput.join("\n")).toContain("[billing-admin]");
  });

  it("정책 2026-12 P1b: 회원 탈퇴(user_id null) 뒤에도 관리자 환불이 주문을 찾아 끝까지 처리한다", async () => {
    await subscribe();
    const orderId = h.store.orders()[0]?.orderId ?? "";
    h.store.deleteUser(ADULT);
    expect(h.store.orders()[0]?.userId).toBeNull();
    expect(h.store.subscriptions()[0]?.userId).toBeNull();
    const res = await refund({ orderId, reason: "탈퇴 후 환불 요청", entitlementAction: "revoke_now", idempotencyKey: "refund-key-del1" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "done", canceledAmount: 27000, orderStatus: "canceled", subscriptionStatus: "refunded" });
    expect(h.toss.actualCancels).toBe(1);

    // 응답 유실 → 다음 tick이 같은 키로 확정(재전송 경로도 회원 없이 동작)
    await subscribe("tok-apple");
    const otherOrder = h.store.orders().find((o) => o.userId === USERS["tok-apple"]);
    h.store.deleteUser(USERS["tok-apple"] ?? "");
    h.toss.queueCancel({ type: "timeout_before_cancel" });
    const lost = await refund({ orderId: otherOrder?.orderId ?? "", reason: "탈퇴 후 환불", entitlementAction: "revoke_now", idempotencyKey: "refund-key-del2" });
    expect(lost.body.status).toBe("unknown");
    h.setNow(new Date(h.now().getTime() + 15 * 60_000));
    expect((await tick()).status).toBe(200);
    expect(h.store.refunds().find((r) => r.idempotencyKey === "refund-key-del2")).toMatchObject({ status: "done" });
    expect(consoleOutput.join("\n")).not.toMatch(/payment_orders\.user_id|subscriptions\.user_id/);
  });

  it("부분 환불 → keep_until_period_end(해지 예약), 초과 409, 진행 중 409", async () => {
    await subscribe();
    const orderId = h.store.orders()[0]?.orderId ?? "";
    const part = await refund({ orderId, amount: 10000, reason: "일부", entitlementAction: "keep_until_period_end", idempotencyKey: "refund-key-0003" });
    expect(part.body).toMatchObject({ status: "done", canceledAmount: 10000, orderStatus: "partial_canceled", subscriptionStatus: "cancel_scheduled" });
    const over = await refund({ orderId, amount: 20000, reason: "초과", entitlementAction: "keep_until_period_end", idempotencyKey: "refund-key-0004" });
    expect(over.status).toBe(409);
    expect(over.body.error.code).toBe("refund_exceeds_amount");

    h.toss.queueCancel({ type: "timeout_before_cancel" });
    const lost = await refund({ orderId, amount: 1000, reason: "유실", entitlementAction: "keep_until_period_end", idempotencyKey: "refund-key-0005" });
    expect(lost.body.status).toBe("unknown");
    const busy = await refund({ orderId, amount: 1000, reason: "다른 키", entitlementAction: "keep_until_period_end", idempotencyKey: "refund-key-0006" });
    expect(busy.body.error.code).toBe("refund_in_progress");
    expect((await refund({ orderId: "pq_missing_order", reason: "x", entitlementAction: "revoke_now", idempotencyKey: "refund-key-0007" })).status).toBe(404);
  });

  it("토스 호출 전 저장소 예외 → 환불 잠금을 풀어(failed) 새 키로 다시 할 수 있다(R4)", async () => {
    await subscribe();
    const orderId = h.store.orders()[0]?.orderId ?? "";
    h.store.patchOrder(h.store.orders()[0]?.id ?? "", { paymentKey: null });
    h.toss.client.getPaymentByOrderId = () => Promise.reject(new Error("lookup down"));
    expect((await refund({ orderId, reason: "x", entitlementAction: "revoke_now", idempotencyKey: "refund-key-0008" })).status).toBe(500);
    expect(h.store.refunds()[0]?.status).toBe("failed");
    expect(h.toss.calls.cancel).toHaveLength(0);
  });

  it("3-3 D4: 관리자 해지 예약(keep_until_period_end)은 사용자가 되돌릴 수 없다 — 409 cancel_not_undoable, 구독 불변", async () => {
    await subscribe();
    const orderId = h.store.orders()[0]?.orderId ?? "";
    const part = await refund({ orderId, amount: 10000, reason: "일부", entitlementAction: "keep_until_period_end", idempotencyKey: "rf_d4_0001" });
    expect(part.body).toMatchObject({ status: "done", subscriptionStatus: "cancel_scheduled" });
    expect(sub()).toMatchObject({ status: "cancel_scheduled", cancelSource: "admin" });

    const view = await getSubscription();
    expect(view.body).toMatchObject({ status: "cancel_scheduled", cancelScheduled: true, canUndoCancel: false, actions: { undoCancel: false, cancel: false } });

    const undo = await request(h.app).post("/api/billing/cancel/undo").set(auth("tok-adult"));
    expect(undo.status).toBe(409);
    expect(undo.body.error.code).toBe("cancel_not_undoable");
    expect(sub()).toMatchObject({ status: "cancel_scheduled", cancelSource: "admin", nextBillingAt: null });

    // 저장소(RPC 흉내)도 같은 규칙 — 서버 사전 검사를 건너뛰어도 되돌리지 않는다(마이그레이션 3-3).
    const direct = await h.store.opsRepo.undoCancel(ADULT, h.now());
    expect(direct.outcome).toBe("not_undoable");
    expect(sub().status).toBe("cancel_scheduled");

    // 사전 검사와 RPC 사이에 상태가 바뀐 경우(경합): RPC의 not_undoable도 같은 409로 응답한다.
    vi.spyOn(h.store.opsRepo, "getLatestSubscription").mockResolvedValueOnce(null);
    const raced = await request(h.app).post("/api/billing/cancel/undo").set(auth("tok-adult"));
    expect(raced.status).toBe(409);
    expect(raced.body.error.code).toBe("cancel_not_undoable");
    expect(sub().status).toBe("cancel_scheduled");
  });

  it("3-3 D4: 사용자가 직접 한 해지 예약은 그대로 되돌릴 수 있다", async () => {
    await subscribe();
    expect((await request(h.app).post("/api/billing/cancel").set(auth("tok-adult"))).status).toBe(200);
    expect(sub()).toMatchObject({ status: "cancel_scheduled", cancelSource: "user" });
    expect((await getSubscription()).body).toMatchObject({ canUndoCancel: true, actions: { undoCancel: true } });
    const undo = await request(h.app).post("/api/billing/cancel/undo").set(auth("tok-adult"));
    expect(undo.status).toBe(200);
    expect(undo.body).toMatchObject({ status: "active" });
  });

  it("3-3 D5: 지난 기간 주문 + revoke_now는 409(구독·주문 불변, 토스 0회), none은 허용, 현재 기간 주문 revoke_now는 그대로", async () => {
    await subscribe();
    h.setNow(kst("2027-02-15T03:00"));
    await tick();
    const initial = h.store.orders().find((o) => o.kind === "initial");
    const renewal = h.store.orders().find((o) => o.kind === "renewal");
    expect(renewal?.status).toBe("paid");
    h.setNow(kst("2027-02-20T10:00"));

    const past = await refund({ orderId: initial?.orderId, reason: "지난 기간", entitlementAction: "revoke_now", idempotencyKey: "rf_d5_0001" });
    expect(past.status).toBe(409);
    expect(past.body.error.code).toBe("conflict");
    expect(past.body.error.message).toContain("revoke_now");
    expect(h.toss.calls.cancel).toHaveLength(0);
    expect(h.store.refunds()).toHaveLength(0);
    expect(sub()).toMatchObject({ status: "active", currentPeriodEnd: kst("2027-03-16T00:00") });
    expect(h.store.orders().find((o) => o.id === initial?.id)?.status).toBe("paid");

    // 저장소(RPC 흉내)도 같은 규칙(마이그레이션 3-3 billing_request_refund past_period).
    const direct = await h.store.opsRepo.requestRefund({ orderUuid: initial?.id ?? "", amount: null, reason: "x", requestedBy: "admin:x", action: "revoke_now", idempotencyKey: "rf_d5_direct" });
    expect(direct.outcome).toBe("past_period");

    const none = await refund({ orderId: initial?.orderId, amount: 5000, reason: "지난 기간 일부", entitlementAction: "none", idempotencyKey: "rf_d5_0002" });
    expect(none.status).toBe(200);
    expect(none.body).toMatchObject({ status: "done", orderStatus: "partial_canceled", subscriptionStatus: "active" });

    const current = await refund({ orderId: renewal?.orderId, reason: "이번 기간", entitlementAction: "revoke_now", idempotencyKey: "rf_d5_0003" });
    expect(current.status).toBe(200);
    expect(current.body).toMatchObject({ status: "done", subscriptionStatus: "refunded" });
  });

  it("3-3 D7: revoke_now 환불 뒤 재구독(start·confirm) → 새 active 구독", async () => {
    await subscribe();
    const orderId = h.store.orders()[0]?.orderId ?? "";
    h.setNow(kst("2027-01-18T10:00"));
    const res = await refund({ orderId, reason: "청약 철회", entitlementAction: "revoke_now", idempotencyKey: "rf_d7_0001" });
    expect(res.body).toMatchObject({ status: "done", subscriptionStatus: "refunded" });
    expect((await status()).body.canUseAi).toBe(false);

    h.setNow(kst("2027-01-20T11:00"));
    const start = await request(h.app)
      .post("/api/billing/checkout/start")
      .set(auth("tok-adult"))
      .send({ planId: "basic_monthly", agreeRecurring: true, agreeTermsRefund: true, shownNextBillingDate: "2027-02-20" });
    expect(start.status).toBe(200);
    const { checkoutId, customerKey } = start.body as { checkoutId: string; customerKey: string };
    const confirmed = await request(h.app).post("/api/billing/checkout/confirm").set(auth("tok-adult")).send({ checkoutId, authKey: newAuthKey(), customerKey });
    expect(confirmed.body.outcome).toBe("succeeded");

    const mine = h.store.subscriptions().filter((s) => s.userId === ADULT);
    expect(mine.map((s) => s.status).sort()).toEqual(["active", "refunded"]);
    const fresh = mine.find((s) => s.status === "active");
    expect(fresh?.billingAnchorDay).toBe(20);
    expect(fresh?.currentPeriodEnd).toEqual(kst("2027-02-21T00:00"));
    expect((await status()).body.canUseAi).toBe(true);
    expect((await getSubscription()).body).toMatchObject({ status: "active", notice: null });
  });

  /** 02:50 현재 기간 주문 revoke_now → 토스는 처리 중(응답 유실) → unknown. */
  async function revokeNowUnknownBeforeRenewal(idempotencyKey: string) {
    await subscribe();
    const initial = h.store.orders().find((o) => o.kind === "initial");
    h.setNow(kst("2027-02-15T02:50"));
    h.toss.queueCancel({ type: "late_cancel" });
    const first = await refund({ orderId: initial?.orderId, reason: "청약 철회", entitlementAction: "revoke_now", idempotencyKey });
    expect(first.status).toBe(200);
    expect(first.body.status).toBe("unknown");
    // 03:00 tick: 같은 키 재전송은 토스 처리 중(409)이라 미확정 유지, 갱신 결제는 성공해 기간이 넘어간다.
    h.setNow(kst("2027-02-15T03:00"));
    await tick();
    const renewal = h.store.orders().find((o) => o.kind === "renewal");
    expect(renewal?.status).toBe("paid");
    expect(h.store.refunds()[0]?.status).toBe("unknown");
    expect(sub()).toMatchObject({ status: "active", currentPeriodEnd: kst("2027-03-16T00:00") });
    // 토스에 취소가 늦게 반영된다(이후 같은 키 재요청은 첫 결과 재생).
    h.toss.landLateCancels();
    return { initial, renewal };
  }

  function expectDowngradedApplied(initialUuid: string | undefined) {
    expect(sub()).toMatchObject({ status: "active", currentPeriodEnd: kst("2027-03-16T00:00"), refundedAt: null });
    expect(sub().nextBillingAt).not.toBeNull();
    expect(h.store.orders().find((o) => o.id === initialUuid)).toMatchObject({ status: "canceled", canceledAmount: 27000 });
    expect(h.store.orders().find((o) => o.kind === "renewal")?.status).toBe("paid");
    expect(h.store.refunds()).toHaveLength(1);
    expect(h.store.refunds()[0]).toMatchObject({ status: "done", entitlementAction: "revoke_now", errorCode: "REVOKE_PAST_PERIOD_DOWNGRADED" });
    expect(h.toss.actualCancels).toBe(1);
    const alertsOut = consoleOutput.filter((line) => line.startsWith('[billing-alert] {"kind":"refund_revoke_downgraded"'));
    expect(alertsOut).toHaveLength(1);
    expect(alertsOut[0]).toContain('"level":"critical"');
  }

  it("3-3 QA M1: 미확정 revoke_now가 갱신 뒤 tick 재전송으로 반영되면 구독을 refunded로 바꾸지 않는다(갱신 기간 유지 + 알림, 주문·환불 기록 정상)", async () => {
    const { initial } = await revokeNowUnknownBeforeRenewal("rf_m1_0001");
    h.setNow(kst("2027-02-15T03:20"));
    await tick();
    expectDowngradedApplied(initial?.id);
    expect((await status()).body.canUseAi).toBe(true);
    expect((await getSubscription()).body).toMatchObject({ status: "active" });
  });

  it("3-3 QA M1: 같은 상황에서 관리자가 같은 키로 다시 부르면 사전 검사가 막지 않고(RPC existing과 같은 순서) 같은 가드로 반영된다", async () => {
    const { initial } = await revokeNowUnknownBeforeRenewal("rf_m1_0002");
    h.setNow(kst("2027-02-15T03:20"));
    const again = await refund({ orderId: initial?.orderId, reason: "청약 철회", entitlementAction: "revoke_now", idempotencyKey: "rf_m1_0002" });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ status: "done", orderStatus: "canceled", subscriptionStatus: "active" });
    expectDowngradedApplied(initial?.id);
    // 새 키로 같은 지난 기간 주문 revoke_now는 사전 검사가 막는다(환불 불가 상태라 RPC 순서대로 not_refundable이 먼저).
    const fresh = await refund({ orderId: initial?.orderId, reason: "x", entitlementAction: "revoke_now", idempotencyKey: "rf_m1_0003" });
    expect(fresh.status).toBe(409);
    expect(fresh.body.error.message).toBe("환불할 수 없는 주문이에요.");
  });

  it("3-3 QA M1: 지난 기간 주문 + 새 키 revoke_now인데 그 주문에 미확정 환불이 있으면 revoke_past_period가 refund_in_progress보다 먼저(RPC와 같은 순서)", async () => {
    await revokeNowUnknownBeforeRenewal("rf_m1_0004");
    const initial = h.store.orders().find((o) => o.kind === "initial");
    const res = await refund({ orderId: initial?.orderId, reason: "x", entitlementAction: "revoke_now", idempotencyKey: "rf_m1_0005" });
    expect(res.status).toBe(409);
    expect(res.body.error.details).toMatchObject({ reason: "revoke_past_period" });
    const none = await refund({ orderId: initial?.orderId, reason: "x", entitlementAction: "none", idempotencyKey: "rf_m1_0006" });
    expect(none.status).toBe(409);
    expect(none.body.error.code).toBe("refund_in_progress");
    expect(h.store.refunds()).toHaveLength(1);
  });

  describe("3-3 QA M2: 마이그레이션 3-3 적용 전(구 RPC)에도 서버 사전 검사가 RPC 호출 전에 막는다", () => {
    it("해지 취소: 구 billing_undo_cancel(관리자 해지 예약도 restored)을 부르기 전에 409 cancel_not_undoable, RPC 0회", async () => {
      await subscribe();
      const orderId = h.store.orders()[0]?.orderId ?? "";
      expect((await refund({ orderId, amount: 10000, reason: "일부", entitlementAction: "keep_until_period_end", idempotencyKey: "rf_m2_0001" })).body.status).toBe("done");
      const oldRpc = vi.spyOn(h.store.opsRepo, "undoCancel").mockResolvedValue({
        outcome: "restored",
        subscriptionId: sub().id,
        status: "active",
        currentPeriodEnd: sub().currentPeriodEnd,
        nextBillingAt: kst("2027-02-15T00:00"),
        dueNow: false,
      });
      const undo = await request(h.app).post("/api/billing/cancel/undo").set(auth("tok-adult"));
      expect(undo.status).toBe(409);
      expect(undo.body.error.code).toBe("cancel_not_undoable");
      expect(oldRpc).toHaveBeenCalledTimes(0);
      expect(sub()).toMatchObject({ status: "cancel_scheduled", cancelSource: "admin" });
    });

    it("환불: 구 billing_request_refund(past_period 없이 created)를 부르기 전에 409 revoke_past_period, RPC 0회·토스 0회", async () => {
      await subscribe();
      h.setNow(kst("2027-02-15T03:00"));
      await tick();
      const initial = h.store.orders().find((o) => o.kind === "initial");
      h.setNow(kst("2027-02-20T10:00"));
      const oldRpc = vi.spyOn(h.store.opsRepo, "requestRefund").mockResolvedValue({
        outcome: "created",
        refundId: "rf-old-rpc",
        status: "requested",
        amount: 27000,
        orderUuid: initial?.id ?? null,
        createdAt: h.now(),
      });
      const res = await refund({ orderId: initial?.orderId, reason: "지난 기간", entitlementAction: "revoke_now", idempotencyKey: "rf_m2_0002" });
      expect(res.status).toBe(409);
      expect(res.body.error.details).toMatchObject({ reason: "revoke_past_period" });
      expect(oldRpc).toHaveBeenCalledTimes(0);
      expect(h.toss.calls.cancel).toHaveLength(0);
      expect(sub()).toMatchObject({ status: "active", currentPeriodEnd: kst("2027-03-16T00:00") });
    });
  });
});

describe("중복 승인 자동 전액 취소(DQ-11)", () => {
  it("같은 기간에 paid가 있는데 실패 주문이 토스 DONE → duplicate → 대사가 전액 취소 + 알림, 구독 불변", async () => {
    await subscribe();
    const paid = h.store.orders()[0];
    if (!paid) throw new Error("주문 없음");
    const created = await h.store.repo.createOrder({
      orderId: "pq_r_duplicate0000000000000000000001",
      userId: ADULT,
      subscriptionId: paid.subscriptionId,
      kind: "initial",
      periodStart: new Date(paid.periodStart.getTime() + 1000),
      periodEnd: paid.periodEnd,
      amount: 27000,
      orderName: "중복",
    });
    if (!("order" in created)) throw new Error("주문 생성 실패");
    h.store.patchOrder(created.order.id, { status: "failed", recheckUntil: new Date(h.now().getTime() + 60 * 60 * 1000) });
    h.toss.markCharged({ billingKey: "k", customerKey: "c", amount: 27000, orderId: created.order.orderId, orderName: "중복", idempotencyKey: created.order.orderId });
    h.setNow(new Date(h.now().getTime() + 60_000));
    await tick();
    const dup = h.store.orders().find((o) => o.id === created.order.id);
    expect(dup).toMatchObject({ status: "duplicate", attention: "duplicate_refunded", canceledAmount: 27000 });
    expect(h.toss.actualCancels).toBe(1);
    expect(sub().status).toBe("active");
    expect(consoleOutput.join("\n")).toContain('"kind":"duplicate_paid"');
    // 다음 tick에서 다시 취소하지 않는다
    await tick();
    expect(h.toss.calls.cancel).toHaveLength(1);
  });
});

describe("비밀값이 로그·응답에 없다(2단계 ⑬ 확장)", () => {
  it("갱신·카드 변경·환불·tick 전체 흐름", async () => {
    const bodies: string[] = [];
    await subscribe();
    const change = await request(h.app).post("/api/billing/card/change/start").set(auth("tok-adult"));
    bodies.push(JSON.stringify(change.body));
    const { changeId, customerKey } = change.body as { changeId: string; customerKey: string };
    bodies.push(JSON.stringify((await request(h.app).post("/api/billing/card/change/confirm").set(auth("tok-adult")).send({ changeId, authKey: "auth-key-SECRET-P3", customerKey })).body));
    h.setNow(kst("2027-02-15T03:00"));
    h.toss.queueCharge({ type: "timeout_after_charge" });
    bodies.push(JSON.stringify((await tick()).body));
    bodies.push(JSON.stringify((await getSubscription()).body));
    bodies.push(JSON.stringify((await request(h.app).get("/api/billing/payments").set(auth("tok-adult"))).body));
    bodies.push(JSON.stringify((await tick("wrong")).body));
    const orderId = h.store.orders()[0]?.orderId ?? "";
    bodies.push(
      JSON.stringify(
        (
          await request(h.app)
            .post("/admin/billing/refund")
            .set({ "X-Admin-Token": TEST_ADMIN_TOKEN, ...auth("tok-admin") })
            .send({ orderId, reason: "테스트", entitlementAction: "revoke_now", idempotencyKey: "refund-key-secret-1" })
        ).body,
      ),
    );
    const haystack = [...consoleOutput, ...bodies].join("\n");
    for (const secret of [TEST_SECRET_KEY, TEST_CRON_SECRET, TEST_ADMIN_TOKEN, FAKE_BILLING_KEY_PREFIX, "auth-key-SECRET-P3"]) {
      expect(haystack).not.toContain(secret);
    }
  });
});

describe("QA MEDIUM-2 내부·관리자 인증 — 실패만 제한, 정상 호출은 막히지 않는다", () => {
  it("틀린 시크릿 31회 → 429, 그래도 올바른 시크릿 tick은 200", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 31; i += 1) statuses.push((await tick("wrong-secret")).status);
    expect(statuses.slice(0, 30).every((s) => s === 401)).toBe(true);
    expect(statuses[30]).toBe(429);
    const valid = await tick();
    expect(valid.status).toBe(200);
    expect(valid.body.ran).toBe(true);
  });

  it("틀린 관리자 토큰 21회 → 429, 올바른 토큰 호출은 429가 아니다", async () => {
    await subscribe();
    const orderId = h.store.orders()[0]?.orderId ?? "";
    const body = { orderId, reason: "x", entitlementAction: "revoke_now", idempotencyKey: "refund-key-limit-1" };
    let last = 0;
    for (let i = 0; i < 21; i += 1) last = (await request(h.app).post("/admin/billing/refund").set({ "X-Admin-Token": "wrong", ...auth("tok-admin") }).send(body)).status;
    expect(last).toBe(429);
    const ok = await request(h.app).post("/admin/billing/refund").set({ "X-Admin-Token": TEST_ADMIN_TOKEN, ...auth("tok-admin") }).send(body);
    expect(ok.status).toBe(200);
  });
});

describe("QA MEDIUM-1·3 미확정 환불의 출구(3-2 §1.1: 같은 키 재전송 — 3-1의 30분 해제를 대체)", () => {
  async function adminRefund(idempotencyKey: string, extra: Record<string, unknown> = {}) {
    const orderId = h.store.orders()[0]?.orderId ?? "";
    return request(h.app)
      .post("/admin/billing/refund")
      .set({ "X-Admin-Token": TEST_ADMIN_TOKEN, ...auth("tok-admin") })
      .send({ orderId, reason: "테스트", entitlementAction: "revoke_now", idempotencyKey, ...extra });
  }

  it("요청 미도달(타임아웃) → unknown(다른 키는 409) → 2분 뒤 tick이 같은 키·같은 금액으로 재전송 → done, 실제 취소 1회", async () => {
    await subscribe();
    const start = h.now().getTime();
    h.toss.queueCancel({ type: "timeout_before_cancel" });
    expect((await adminRefund("refund-key-u-0001")).body.status).toBe("unknown");
    expect((await adminRefund("refund-key-u-0002")).body.error.code).toBe("refund_in_progress");
    h.setNow(new Date(start + 1 * 60 * 1000));
    await tick();
    expect(h.toss.calls.cancel).toHaveLength(1);
    expect(h.store.refunds()[0]?.status).toBe("unknown");

    h.setNow(new Date(start + 3 * 60 * 1000));
    await tick();
    expect(h.store.refunds()[0]?.status).toBe("done");
    expect(h.toss.calls.cancel.map((c) => c.input.idempotencyKey)).toEqual(["refund-key-u-0001", "refund-key-u-0001"]);
    expect(h.toss.calls.cancel[1]?.input).toMatchObject({ cancelAmount: 27000, cancelReason: "테스트" });
    expect(h.toss.actualCancels).toBe(1);
    expect((await adminRefund("refund-key-u-0001")).body).toMatchObject({ status: "done", canceledAmount: 27000 });
    expect(h.toss.calls.cancel).toHaveLength(2);
  });

  it("응답 유실 + 조회 실패 → unknown, 다음 tick이 같은 키로 재전송 → 첫 결과 재생으로 done(실제 재취소 0)", async () => {
    await subscribe();
    h.toss.queueCancel({ type: "timeout_after_cancel" });
    const original = h.toss.client.getPaymentByOrderId.bind(h.toss.client);
    let failOnce = true;
    h.toss.client.getPaymentByOrderId = (orderId: string) => {
      if (failOnce) {
        failOnce = false;
        return Promise.reject(new Error("lookup timeout"));
      }
      return original(orderId);
    };
    expect((await adminRefund("refund-key-u-0004")).body.status).toBe("unknown");
    h.setNow(new Date(h.now().getTime() + 3 * 60 * 1000));
    await tick();
    expect(h.store.refunds()[0]?.status).toBe("done");
    expect(h.store.orders()[0]).toMatchObject({ status: "canceled", canceledAmount: 27000 });
    expect(h.toss.actualCancels).toBe(1);
  });

  it("토스 4xx(이미 취소됨)면 조회부터 — 취소가 반영돼 있으면 done", async () => {
    await subscribe();
    const order = h.store.orders()[0];
    await h.toss.client.cancelPayment(order?.paymentKey ?? "", { cancelReason: "콘솔 취소", idempotencyKey: "console-cancel" });
    const res = await adminRefund("refund-key-u-0005");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "done", orderStatus: "canceled" });
    expect(h.toss.actualCancels).toBe(1);
  });

  it("토스 4xx 거절 뒤 failed 기록이 한 번 실패해도 unknown으로 남지 않는다(failed로 해제)", async () => {
    await subscribe();
    h.toss.queueCancel({ type: "reject", code: "NOT_CANCELABLE_PAYMENT" });
    h.store.inject("applyRefund", 1);
    expect((await adminRefund("refund-key-u-0006")).status).toBe(500);
    expect(h.store.refunds()[0]).toMatchObject({ status: "failed", errorCode: "NOT_CANCELABLE_PAYMENT" });
    expect((await adminRefund("refund-key-u-0007")).body.status).toBe("done");
  });

  describe("환불 예외 주입 매트릭스 — 이중 환불 0, DB 취소액 = 토스 취소액, 미확정 잔류 0", () => {
    const methods = ["requestRefund", "getOrderByOrderId", "applyRefund", "getOrderDetail", "listOpenRefunds"];
    const behaviors = [
      { type: "success" } as const,
      { type: "timeout_after_cancel" } as const,
      { type: "timeout_before_cancel" } as const,
      { type: "reject" } as const,
    ];
    for (const behavior of behaviors) {
      for (const method of methods) {
        for (const nth of [1, 2]) {
          it(`${behavior.type} × ${method} #${nth}`, async () => {
            await subscribe();
            const start = h.now().getTime();
            h.toss.queueCancel(behavior);
            h.store.inject(method, nth);
            await adminRefund("refund-key-m-0001");
            h.store.clearInjections();
            await adminRefund("refund-key-m-0001");
            for (const minutes of [5, 15, 35, 45]) {
              h.setNow(new Date(start + minutes * 60 * 1000));
              await tick();
            }
            const order = h.store.orders()[0];
            const tossCanceled = (h.toss.paymentFor(order?.orderId ?? "")?.cancels ?? []).reduce((sum, c) => sum + (c.cancelAmount ?? 0), 0);
            expect(h.toss.actualCancels).toBeLessThanOrEqual(1);
            expect(order?.canceledAmount).toBe(tossCanceled);
            expect(h.store.refunds().filter((r) => r.status === "requested" || r.status === "unknown")).toHaveLength(0);
            if (tossCanceled > 0) expect(h.store.refunds().some((r) => r.status === "done")).toBe(true);
          });
        }
      }
    }
  });
});

describe("QA LOW-4 중복 자동 취소 실패는 한 번만 알린다", () => {
  async function makeDuplicate() {
    await subscribe();
    const paid = h.store.orders()[0];
    if (!paid) throw new Error("주문 없음");
    const created = await h.store.repo.createOrder({
      orderId: "pq_r_duplicate0000000000000000000002",
      userId: ADULT,
      subscriptionId: paid.subscriptionId,
      kind: "initial",
      periodStart: new Date(paid.periodStart.getTime() + 1000),
      periodEnd: paid.periodEnd,
      amount: 27000,
      orderName: "중복",
    });
    if (!("order" in created)) throw new Error("주문 생성 실패");
    h.store.patchOrder(created.order.id, { status: "failed", recheckUntil: new Date(h.now().getTime() + 60 * 60 * 1000) });
    h.toss.markCharged({ billingKey: "k", customerKey: "c", amount: 27000, orderId: created.order.orderId, orderName: "중복", idempotencyKey: created.order.orderId });
    return created.order;
  }

  it("취소 거절 → duplicate_refund_failed 1회, 이후 tick 재시도·재알림 없음", async () => {
    const dup = await makeDuplicate();
    h.toss.queueCancel({ type: "reject" });
    for (let i = 1; i <= 3; i += 1) {
      h.setNow(new Date(h.now().getTime() + 10 * 60 * 1000));
      await tick();
    }
    expect(consoleOutput.filter((line) => line.includes('"kind":"duplicate_refund_failed"'))).toHaveLength(1);
    expect(h.toss.calls.cancel).toHaveLength(1);
    expect(h.store.orders().find((o) => o.id === dup.id)?.attention).toBe("duplicate_refund_failed");
  });

  it("다른 환불이 진행 중이면 조용히 넘기지 않고 duplicate_refund_pending 알림", async () => {
    const dup = await makeDuplicate();
    // 중복 확정 상태를 직접 만들고, 같은 주문에 관리자 환불이 막 열린(미확정) 상황을 만든다.
    h.store.patchOrder(dup.id, { status: "duplicate", attention: "duplicate_paid", approvedAmount: 27000 });
    await h.store.opsRepo.requestRefund({ orderUuid: dup.id, amount: null, reason: "수동", requestedBy: "admin:x", action: "none", idempotencyKey: "manual-dup-1" });
    await tick();
    expect(h.toss.calls.cancel).toHaveLength(0);
    expect(consoleOutput.some((line) => line.includes('"kind":"duplicate_refund_pending"'))).toBe(true);
  });
});
