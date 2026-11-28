/**
 * 결제 Phase 3-2 통합 테스트(계획 `.omc/plans/billing_phase3_2.md` §1.1·§2·§3·§4·§5·§7 시나리오).
 * 실제 createApp + 실제 라우터, 메모리 저장소(3-2 SQL 흉내), fakeTossClient(원장·콘솔 취소·late_cancel), 테스트 전용 웹훅 서명기, 시간 이동 시계.
 * 실제 토스·Supabase 호출 없음.
 */
import type { RenewalPreviewResponse } from "shared-types";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { kst } from "../../test-support/billingFixtures";
import { createHarness, TEST_ADMIN_TOKEN, TEST_CRON_SECRET, TEST_ENCRYPTION_KEY, TEST_WEBHOOK_SECRET, type Harness, type HarnessOptions } from "../../test-support/billingPhase2Harness";
import { signTossWebhook } from "../../test-support/tossWebhookSigner";
import { TossApiError, TossNetworkError } from "../../infrastructure/payments/toss/tossClient";
import { createBillingKeyFingerprinter } from "./billingKeyFingerprint";
import { billingKeyAad, createSecretBox, parseEncryptionKey } from "./secretBox";
import { TOSS_DAILY_LEASE } from "./tossDailyReconcileService";

const getUserMock = vi.fn();

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ auth: { getUser: getUserMock } })),
}));

let userSeq = 0;
let USERS: Record<string, string> = {};
let ADMIN = "";
let ADULT = "";

function nextUsers(): void {
  userSeq += 1;
  const n = String(userSeq).padStart(8, "0");
  USERS = {
    "tok-adult": `e${n.slice(1)}-0000-4000-8000-000000000031`,
    "tok-second": `f${n.slice(1)}-0000-4000-8000-000000000032`,
    "tok-admin": `c${n.slice(1)}-0000-4000-8000-000000000034`,
  };
  ADMIN = USERS["tok-admin"] ?? "";
  ADULT = USERS["tok-adult"] ?? "";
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

function alerts(kind: string): number {
  return consoleOutput.filter((line) => line.includes(`"kind":"${kind}"`)).length;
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
  return `auth-key-P32-RAW-${authSeq}`;
}

async function subscribe(token = "tok-adult") {
  await request(h.app).post("/api/billing/age-declaration").set(auth(token)).send({ declaration: "adult_19_plus" });
  const start = await request(h.app)
    .post("/api/billing/checkout/start")
    .set(auth(token))
    .send({ planId: "basic_monthly", agreeRecurring: true, agreeTermsRefund: true, shownNextBillingDate: "2027-02-15" });
  expect(start.status).toBe(200);
  const { checkoutId, customerKey } = start.body as { checkoutId: string; customerKey: string };
  const confirmed = await request(h.app).post("/api/billing/checkout/confirm").set(auth(token)).send({ checkoutId, authKey: newAuthKey(), customerKey });
  expect(confirmed.body.outcome).toBe("succeeded");
}

async function tick() {
  return request(h.app).post("/internal/billing/tick").set("Authorization", `Bearer ${TEST_CRON_SECRET}`);
}

function setNow(date: Date): void {
  h.setNow(date);
}

const KEY = parseEncryptionKey(TEST_ENCRYPTION_KEY) ?? Buffer.alloc(32);
const fingerprint = createBillingKeyFingerprinter(KEY);

/** 사용자 활성 카드의 빌링키 원문(테스트에서만 복호화). */
function billingKeyOf(userId: string): string {
  const method = h.store.methods().find((m) => m.userId === userId && m.status === "active");
  if (!method) throw new Error("카드 없음");
  return createSecretBox(KEY).open(method.billingKeyEncrypted, billingKeyAad(userId));
}

function deletedEvent(billingKey: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ eventType: "BILLING_DELETED", createdAt: "2027-01-15T14:00:00", data: { billingKey, reason: null }, ...extra });
}

async function sendWebhook(body: string, options: { secret?: string; time?: string; variant?: "utf8" | "hex"; signature?: string; contentType?: string } = {}) {
  const signed = signTossWebhook(body, options.secret ?? TEST_WEBHOOK_SECRET, { time: options.time ?? String(Math.floor(h.now().getTime() / 1000)), ...(options.variant ? { variant: options.variant } : {}) });
  return request(h.app)
    .post("/api/billing/webhook")
    .set("Content-Type", options.contentType ?? "application/json")
    .set("tosspayments-webhook-signature", options.signature ?? signed.signature)
    .set("tosspayments-webhook-transmission-time", signed.time)
    .send(body);
}

async function adminRefund(idempotencyKey: string, extra: Record<string, unknown> = {}) {
  const orderId = h.store.orders()[0]?.orderId ?? "";
  return request(h.app)
    .post("/admin/billing/refund")
    .set({ "X-Admin-Token": TEST_ADMIN_TOKEN, ...auth("tok-admin") })
    .send({ orderId, reason: "테스트", entitlementAction: "revoke_now", idempotencyKey, ...extra });
}

// ───────────────────────────────────────────────────────────────────────────
describe("§2 토스 웹훅 BILLING_DELETED", () => {
  it("정상 서명(utf8·hex 모두) → 200, 사용 중 카드 deleted + billing_key_deleted 1회, 구독은 그대로, 로그에 billingKey 없음", async () => {
    await subscribe();
    const billingKey = billingKeyOf(ADULT);
    const res = await sendWebhook(deletedEvent(billingKey, { eventId: "evt-1" }), { variant: "hex" });
    expect(res.status).toBe(200);
    expect(h.store.methods().find((m) => m.userId === ADULT)?.status).toBe("deleted");
    expect(h.store.subscriptions()[0]?.status).toBe("active");
    expect(alerts("billing_key_deleted")).toBe(1);
    expect(consoleOutput.some((l) => l.includes('"variant":"hex"'))).toBe(true);
    const webhook = h.store.webhooks()[0];
    expect(webhook).toMatchObject({ status: "processed", outcome: "deleted_in_use", dedupeKey: "evt:evt-1", fingerprint: fingerprint(billingKey) });
    expect(JSON.stringify(h.store.webhooks())).not.toContain(billingKey);
    expect(consoleOutput.join("\n")).not.toContain(billingKey);
    // utf8 키 해석도 통과(같은 이벤트 → 중복 200)
    expect((await sendWebhook(deletedEvent(billingKey, { eventId: "evt-1" }), { variant: "utf8" })).status).toBe(200);
    expect(alerts("billing_key_deleted")).toBe(1);
  });

  it("카드 삭제 뒤: 구독 조회 noticeCode card_deleted·changeCard true(active·해지 예약 모두, 오너 B2), 다음 갱신은 no_card → past_due", async () => {
    await subscribe();
    await sendWebhook(deletedEvent(billingKeyOf(ADULT)));
    const view = await request(h.app).get("/api/billing/subscription").set(auth("tok-adult"));
    expect(view.body).toMatchObject({ status: "active", cardStatus: "deleted", noticeCode: "card_deleted" });
    expect(view.body.actions.changeCard).toBe(true);
    expect(view.body.notice).toBeNull();
    expect((await request(h.app).post("/api/billing/cancel").set(auth("tok-adult"))).status).toBe(200);
    const scheduled = await request(h.app).get("/api/billing/subscription").set(auth("tok-adult"));
    expect(scheduled.body).toMatchObject({ status: "cancel_scheduled", noticeCode: "card_deleted" });
    expect(scheduled.body.actions.changeCard).toBe(true);
    expect((await request(h.app).post("/api/billing/cancel/undo").set(auth("tok-adult"))).status).toBe(200);
    const sub = h.store.subscriptions()[0];
    setNow(new Date((sub?.nextBillingAt?.getTime() ?? 0) + 3 * 60 * 60 * 1000 + 60_000));
    await tick();
    expect(h.store.subscriptions()[0]?.status).toBe("past_due");
    expect(h.toss.actualCharges).toBe(1);
  });

  it("카드가 멀쩡하면 noticeCode는 null", async () => {
    await subscribe();
    const view = await request(h.app).get("/api/billing/subscription").set(auth("tok-adult"));
    expect(view.body.noticeCode).toBeNull();
  });

  it("위조 서명·시각 5분 초과·서명 헤더 없음 → 401, 상태 변화·저장 0", async () => {
    await subscribe();
    const body = deletedEvent(billingKeyOf(ADULT));
    expect((await sendWebhook(body, { secret: "wrong-secret" })).status).toBe(401);
    expect((await sendWebhook(body, { time: String(Math.floor(h.now().getTime() / 1000) - 301) })).status).toBe(401);
    const noSig = await request(h.app).post("/api/billing/webhook").set("Content-Type", "application/json").send(body);
    expect(noSig.status).toBe(401);
    expect(noSig.body.error.code).toBe("webhook_signature_invalid");
    expect(h.store.webhooks()).toHaveLength(0);
    expect(h.store.methods()[0]?.status).toBe("active");
    // 이유 코드가 다르면 다른 알림(mismatch·time_skew·missing_signature) — 같은 이유의 반복만 10분 집계된다.
    expect(alerts("webhook_signature_invalid")).toBe(3);
  });

  it("실패만 센다: 위조 300건(100건 뒤 429) 뒤에도 같은 IP의 정상 웹훅은 200", async () => {
    await subscribe();
    const body = deletedEvent(billingKeyOf(ADULT));
    const tally: Record<number, number> = {};
    for (let i = 0; i < 300; i += 1) {
      const status = (await sendWebhook(body, { secret: "forged" })).status;
      tally[status] = (tally[status] ?? 0) + 1;
    }
    expect(tally).toEqual({ 401: 100, 429: 200 });
    expect((await sendWebhook(body)).status).toBe(200);
    expect((await sendWebhook(body)).status).toBe(200);
    expect(h.store.methods()[0]?.status).toBe("deleted");
    // 같은 이유(mismatch) 300건은 알림 1줄로 모인다.
    expect(alerts("webhook_signature_invalid")).toBe(1);
  }, 20_000);

  it("eventId 기준 중복 제거·eventId 없으면 본문 해시, 중복·순서 뒤바뀜에도 최종 상태 같음", async () => {
    await subscribe();
    const key = billingKeyOf(ADULT);
    const a = deletedEvent(key, { eventId: "evt-A" });
    const b = deletedEvent(key);
    for (const body of [b, a, b, a, b]) expect((await sendWebhook(body)).status).toBe(200);
    const rows = h.store.webhooks();
    expect(rows.map((r) => r.dedupeKey).sort()).toEqual(["body:" + rows.find((r) => r.dedupeKey.startsWith("body:"))?.dedupeKey.slice(5), "evt:evt-A"].sort());
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.status === "processed")).toBe(true);
    expect(rows.map((r) => r.outcome).sort()).toEqual(["already", "deleted_in_use"]);
    expect(h.store.methods()[0]?.status).toBe("deleted");
    expect(alerts("billing_key_deleted")).toBe(1);
  });

  it("다른 이벤트는 ignored로 저장만(토스 호출 0), 모르는 빌링키는 ignored(not_found)", async () => {
    await subscribe();
    const calls = JSON.stringify(h.toss.calls);
    expect((await sendWebhook(JSON.stringify({ eventType: "PAYMENT_STATUS_CHANGED", createdAt: "2027-01-15T14:00:00", data: { orderId: "pq_x" } }))).status).toBe(200);
    expect((await sendWebhook(deletedEvent("BK_UNKNOWN_KEY"))).status).toBe(200);
    expect(h.store.webhooks().map((w) => [w.status, w.outcome])).toEqual([
      ["ignored", "unsupported_event"],
      ["ignored", "not_found"],
    ]);
    expect(JSON.stringify(h.toss.calls)).toBe(calls);
  });

  it("지문 백필 전(pending_backfill) → failed 보관, tick의 백필 뒤 재처리로 deleted", async () => {
    await subscribe();
    const key = billingKeyOf(ADULT);
    const method = h.store.methods()[0];
    h.store.patchMethod(method?.id ?? "", { billingKeyFingerprint: null });
    expect((await sendWebhook(deletedEvent(key))).status).toBe(200);
    expect(h.store.webhooks()[0]).toMatchObject({ status: "failed", outcome: "pending_backfill" });
    expect(h.store.methods()[0]?.status).toBe("active");
    setNow(new Date(h.now().getTime() + 11 * 60 * 1000));
    await tick();
    expect(h.store.methods()[0]).toMatchObject({ status: "deleted", billingKeyFingerprint: fingerprint(key) });
    expect(h.store.webhooks()[0]).toMatchObject({ status: "processed", outcome: "deleted_in_use" });
  });

  it("원문 그대로 검증: text/plain·공백 포함 본문도 통과(전역 express.json보다 앞에 마운트)", async () => {
    await subscribe();
    const spaced = `{ "eventType" : "BILLING_DELETED",\n  "data": { "billingKey": "${billingKeyOf(ADULT)}" } }`;
    expect((await sendWebhook(spaced, { contentType: "text/plain" })).status).toBe(200);
    expect((await sendWebhook(spaced.replace("BILLING_DELETED", "BILLING_DELETED "), { contentType: "application/json" })).status).toBe(200);
    expect(h.store.methods()[0]?.status).toBe("deleted");
  });

  it("64KB 초과 413, 서명은 맞지만 JSON이 아니면 400 — 둘 다 실패로 세고 본문은 로그에 없음", async () => {
    const big = `{"eventType":"X","pad":"${"A".repeat(70 * 1024)}"}`;
    const tooLarge = await sendWebhook(big);
    expect(tooLarge.status).toBe(413);
    const bad = await sendWebhook("not-json SECRETMARKER");
    expect(bad.status).toBe(400);
    expect(consoleOutput.join("\n")).not.toContain("SECRETMARKER");
    expect(consoleOutput.join("\n")).not.toContain("A".repeat(100));
  });

  it("TOSS_WEBHOOK_SECRET 미설정 → 503(닫힘), 저장 0", async () => {
    setup({ webhook: { secret: "" } });
    const res = await sendWebhook(deletedEvent("BK"));
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("webhook_unavailable");
    expect(h.store.webhooks()).toHaveLength(0);
  });

  it("TOSS_WEBHOOK_KEY_FORMAT=hex면 utf8 서명은 401", async () => {
    setup({ webhook: { keyFormat: "hex" } });
    await subscribe();
    expect((await sendWebhook(deletedEvent(billingKeyOf(ADULT)), { variant: "utf8" })).status).toBe(401);
    expect((await sendWebhook(deletedEvent(billingKeyOf(ADULT)), { variant: "hex" })).status).toBe(200);
  });

  it("저장 실패는 500(토스 재전송), 처리 중 예외는 200 + failed → tick 재처리로 정리(잠금 고착 없음)", async () => {
    await subscribe();
    const key = billingKeyOf(ADULT);
    h.store.inject("recordTossWebhook", 1);
    expect((await sendWebhook(deletedEvent(key, { eventId: "e-9" }))).status).toBe(500);
    expect(consoleOutput.join("\n")).not.toContain(key);
    h.store.inject("markMethodDeleted", 1);
    expect((await sendWebhook(deletedEvent(key, { eventId: "e-9" }))).status).toBe(200);
    expect(h.store.webhooks()[0]).toMatchObject({ status: "failed", outcome: "error" });
    expect(alerts("webhook_processing_failed")).toBe(1);
    setNow(new Date(h.now().getTime() + 11 * 60 * 1000));
    await tick();
    expect(h.store.webhooks()[0]).toMatchObject({ status: "processed" });
    expect(h.store.methods()[0]?.status).toBe("deleted");
  });

  it("finish 기록까지 실패해도 received로 남아 1분 뒤 tick이 처리", async () => {
    await subscribe();
    h.store.inject("markMethodDeleted", 1);
    h.store.inject("finishTossWebhook", 1);
    expect((await sendWebhook(deletedEvent(billingKeyOf(ADULT)))).status).toBe(200);
    expect(h.store.webhooks()[0]?.status).toBe("received");
    setNow(new Date(h.now().getTime() + 2 * 60 * 1000));
    await tick();
    expect(h.store.webhooks()[0]?.status).toBe("processed");
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("T5-d 카드 변경 뒤 이전 빌링키 삭제(best-effort)", () => {
  async function changeCard() {
    const start = await request(h.app).post("/api/billing/card/change/start").set(auth("tok-adult"));
    expect(start.status).toBe(200);
    return request(h.app).post("/api/billing/card/change/confirm").set(auth("tok-adult")).send({ changeId: start.body.changeId, authKey: newAuthKey(), customerKey: start.body.customerKey });
  }

  it("교체 성공 → 이전 빌링키 1회 삭제, 새 카드에 지문 저장", async () => {
    await subscribe();
    const oldKey = billingKeyOf(ADULT);
    const res = await changeCard();
    expect(res.body.outcome).toBe("succeeded");
    expect(h.toss.calls.deleteBillingKey).toEqual([oldKey]);
    const active = h.store.methods().find((m) => m.status === "active");
    expect(active?.billingKeyFingerprint).toBe(fingerprint(billingKeyOf(ADULT)));
    expect(alerts("orphan_billing_key")).toBe(0);
  });

  it("삭제가 두 번 실패해도 카드 변경은 성공, orphan_billing_key 1건(빌링키 원문 없음)", async () => {
    await subscribe();
    const oldKey = billingKeyOf(ADULT);
    h.toss.queueDelete({ type: "server_error" }, { type: "timeout" });
    const res = await changeCard();
    expect(res.body.outcome).toBe("succeeded");
    expect(h.toss.calls.deleteBillingKey).toHaveLength(2);
    expect(alerts("orphan_billing_key")).toBe(1);
    expect(consoleOutput.join("\n")).not.toContain(oldKey);
  });

  it("삭제 웹훅이 와도 이전 카드(replaced)라 알림 없이 deleted", async () => {
    setup({ toss: { onBillingKeyDeleted: () => undefined } });
    await subscribe();
    const oldKey = billingKeyOf(ADULT);
    await changeCard();
    expect((await sendWebhook(deletedEvent(oldKey))).status).toBe(200);
    expect(h.store.webhooks()[0]).toMatchObject({ outcome: "deleted" });
    expect(alerts("billing_key_deleted")).toBe(0);
    expect(h.store.methods().filter((m) => m.status === "active")).toHaveLength(1);
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("§1.1 미확정 환불 — 같은 키 재전송", () => {
  it("late_cancel: 응답 유실 → 재전송 409(처리 중) 백오프 → 토스 반영 뒤 재전송이 첫 결과 재생 → done, 과환불 0(부분 환불)", async () => {
    await subscribe();
    const start = h.now().getTime();
    h.toss.queueCancel({ type: "late_cancel" });
    expect((await adminRefund("rk-late-1", { amount: 10000, entitlementAction: "none" })).body.status).toBe("unknown");
    setNow(new Date(start + 3 * 60 * 1000));
    await tick();
    expect(h.store.refunds()[0]).toMatchObject({ status: "unknown", resendCount: 1, lastTossCode: "IDEMPOTENT_REQUEST_PROCESSING" });
    h.toss.landLateCancels();
    setNow(new Date(start + 8 * 60 * 1000));
    await tick();
    expect(h.store.refunds()[0]?.status).toBe("unknown"); // 백오프(10분) 전에는 다시 보내지 않는다
    setNow(new Date(start + 14 * 60 * 1000));
    await tick();
    expect(h.store.refunds()[0]?.status).toBe("done");
    expect(h.store.orders()[0]).toMatchObject({ status: "partial_canceled", canceledAmount: 10000 });
    expect(h.toss.actualCancels).toBe(1);
    expect(h.toss.paymentFor(h.store.orders()[0]?.orderId ?? "")?.cancels?.map((c) => c.cancelAmount)).toEqual([10000]);
    expect(new Set(h.toss.calls.cancel.map((c) => c.input.idempotencyKey))).toEqual(new Set(["rk-late-1"]));
    expect(h.toss.calls.cancel.every((c) => c.input.cancelAmount === 10000)).toBe(true);
  });

  it("409·429·타임아웃이 이어지면 10분 → 30분 → 2시간 간격으로만 재전송", async () => {
    await subscribe();
    const start = h.now().getTime();
    const spy = vi.spyOn(h.toss.client, "cancelPayment").mockRejectedValue(new TossApiError(409, "IDEMPOTENT_REQUEST_PROCESSING", "처리 중"));
    await adminRefund("rk-backoff-1");
    const sentAt: number[] = [];
    for (let minute = 3; minute <= 200; minute += 1) {
      setNow(new Date(start + minute * 60 * 1000));
      const before = spy.mock.calls.length;
      await tick();
      if (spy.mock.calls.length > before) sentAt.push(minute);
    }
    expect(sentAt.slice(0, 4)).toEqual([3, 13, 43, 163]);
    expect(h.store.refunds()[0]).toMatchObject({ status: "unknown", resendCount: 4 });
  });

  it("같은 5xx 3회 연속 → 조회해서 취소 없으면 failed(REPLAY_SERVER_ERROR) + refund_replay_stuck 1회, 새 키로는 환불 가능", async () => {
    await subscribe();
    const start = h.now().getTime();
    h.toss.queueCancel({ type: "server_error", sticky: true });
    expect((await adminRefund("rk-5xx-1")).body.status).toBe("unknown");
    for (const minute of [3, 14, 45, 60]) {
      setNow(new Date(start + minute * 60 * 1000));
      await tick();
    }
    expect(h.store.refunds()[0]).toMatchObject({ status: "failed", errorCode: "REPLAY_SERVER_ERROR", sameErrorCount: 3 });
    expect(alerts("refund_replay_stuck")).toBe(1);
    expect(h.toss.actualCancels).toBe(0);
    const fresh = await adminRefund("rk-5xx-2");
    expect(fresh.body).toMatchObject({ status: "done", canceledAmount: 27000 });
    expect(h.toss.actualCancels).toBe(1);
  });

  it("4xx 확정 거절 재전송 → 조회 → 이미 취소돼 있으면 done(콘솔 취소와 겹침)", async () => {
    await subscribe();
    const start = h.now().getTime();
    h.toss.queueCancel({ type: "timeout_before_cancel" });
    await adminRefund("rk-4xx-1");
    h.toss.consoleCancel(h.store.orders()[0]?.orderId ?? "");
    setNow(new Date(start + 3 * 60 * 1000));
    await tick();
    expect(h.store.refunds()[0]?.status).toBe("done");
    expect(h.toss.actualCancels).toBe(1);
  });

  it("관리자 같은 키 재호출은 저장된 금액·사유로 다시 보낸다(새 요청 body 무시)", async () => {
    await subscribe();
    h.toss.queueCancel({ type: "timeout_before_cancel" });
    await adminRefund("rk-body-1", { amount: 5000, reason: "처음 사유", entitlementAction: "none" });
    const again = await adminRefund("rk-body-1", { amount: 9000, reason: "다른 사유", entitlementAction: "none" });
    expect(again.body).toMatchObject({ status: "done", canceledAmount: 5000 });
    expect(h.toss.calls.cancel[1]?.input).toMatchObject({ cancelAmount: 5000, cancelReason: "처음 사유", idempotencyKey: "rk-body-1" });
  });

  it("재전송 중 저장소 예외(noteRefundResend·applyRefund)가 나도 다음 tick이 같은 키로 정리(잔류 0·이중 취소 0)", async () => {
    for (const method of ["noteRefundResend", "applyRefund", "getOrderDetail", "listOpenRefunds"]) {
      vi.restoreAllMocks();
      captureConsole();
      nextUsers();
      setup();
      await subscribe();
      const start = h.now().getTime();
      h.toss.queueCancel({ type: "late_cancel" });
      await adminRefund("rk-inj-1");
      h.store.inject(method, 1);
      setNow(new Date(start + 3 * 60 * 1000));
      await tick();
      h.toss.landLateCancels();
      for (const minute of [20, 60, 200]) {
        setNow(new Date(start + minute * 60 * 1000));
        await tick();
      }
      expect(h.store.refunds().filter((r) => r.status === "requested" || r.status === "unknown")).toHaveLength(0);
      expect(h.toss.actualCancels).toBe(1);
      expect(h.store.orders()[0]?.canceledAmount).toBe(27000);
    }
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("§3 일일 전체 대조", () => {
  const DAY = 24 * 60 * 60 * 1000;
  async function dailyTick(at: string) {
    setNow(kst(at));
    return tick();
  }

  it("불일치 0: 다음 날 04:30 이후 1회 실행·보고서·로그, 20시간 안에는 다시 안 함", async () => {
    await subscribe();
    expect((await dailyTick("2027-01-16T04:20")).body.tossDaily).toBeNull();
    const first = await dailyTick("2027-01-16T04:40");
    expect(first.body.tossDaily).toMatchObject({ mismatches: 0, partial: false, tossTransactions: 1, ordersCompared: 1 });
    expect(first.body.tossDaily.windowStart).toBe(kst("2027-01-15T00:00").toISOString());
    expect(first.body.tossDaily.windowEnd).toBe(kst("2027-01-16T00:00").toISOString());
    expect(consoleOutput.some((l) => l.startsWith("[billing-reconcile-daily]"))).toBe(true);
    expect(h.store.reports()).toHaveLength(1);
    expect((await dailyTick("2027-01-16T05:30")).body.tossDaily).toBeNull();
    expect(alerts("daily_reconcile_mismatch")).toBe(0);
    const report = await request(h.app).get("/internal/billing/reconcile-report").set("Authorization", `Bearer ${TEST_CRON_SECRET}`);
    expect(report.body.reports[0]).toMatchObject({ runDate: "2027-01-16", mismatches: 0, partial: false });
    expect((await request(h.app).get("/internal/billing/reconcile-report?date=2027-01-15").set("Authorization", `Bearer ${TEST_CRON_SECRET}`)).body.reports).toEqual([]);
    expect((await request(h.app).get("/internal/billing/reconcile-report?date=bad").set("Authorization", `Bearer ${TEST_CRON_SECRET}`)).status).toBe(400);
    expect((await request(h.app).get("/internal/billing/reconcile-report")).status).toBe(401);
  });

  it("콘솔 부분 취소 → 외부 취소 반영(주문만, 구독 불변) + external_cancel_detected, 다음 날은 불일치 0", async () => {
    await subscribe();
    const orderId = h.store.orders()[0]?.orderId ?? "";
    setNow(kst("2027-01-15T18:00"));
    h.toss.consoleCancel(orderId, 7000);
    const run = await dailyTick("2027-01-16T04:40");
    expect(run.body.tossDaily).toMatchObject({ mismatches: 0, autoFixed: 1 });
    expect(h.store.orders()[0]).toMatchObject({ status: "partial_canceled", canceledAmount: 7000 });
    expect(h.store.refunds()).toEqual([expect.objectContaining({ requestedBy: "external:toss", status: "done", amount: 7000, entitlementAction: "none" })]);
    expect(h.store.subscriptions()[0]?.status).toBe("active");
    expect(alerts("external_cancel_detected")).toBe(1);
    // 같은 창을 다시 보더라도(겹침 1시간) 중복 반영 없음
    h.store.patchLease(TOSS_DAILY_LEASE, { lastResult: { succeededAt: null, coveredUntil: kst("2027-01-15T19:00").toISOString() }, lastFinishedAt: kst("2027-01-16T04:40") });
    await dailyTick("2027-01-16T05:20");
    expect(h.store.refunds()).toHaveLength(1);
    expect(h.store.orders()[0]?.canceledAmount).toBe(7000);
  });

  it("전액 콘솔 취소 → canceled", async () => {
    await subscribe();
    h.toss.consoleCancel(h.store.orders()[0]?.orderId ?? "");
    await dailyTick("2027-01-16T04:40");
    expect(h.store.orders()[0]).toMatchObject({ status: "canceled", canceledAmount: 27000 });
  });

  it("late_refund_matched: 기한 해제(UNRESOLVED_EXPIRED)된 환불이 토스에 늦게 반영 → 그 행을 done으로 + refund_landed_late", async () => {
    await subscribe();
    vi.spyOn(h.toss.client, "cancelPayment").mockRejectedValueOnce(new TossNetworkError("timeout", "x"));
    expect((await adminRefund("rk-lmatch-1", { amount: 12000, entitlementAction: "none" })).body.status).toBe("unknown");
    const refund = h.store.refunds()[0];
    h.store.patchRefund(refund?.id ?? "", { status: "failed", errorCode: "UNRESOLVED_EXPIRED" });
    h.toss.consoleCancel(h.store.orders()[0]?.orderId ?? "", 12000);
    await dailyTick("2027-01-16T04:40");
    expect(h.store.refunds()).toEqual([expect.objectContaining({ id: refund?.id, status: "done", errorCode: "LATE_REFUND_MATCHED" })]);
    expect(h.store.orders()[0]).toMatchObject({ canceledAmount: 12000 });
    expect(alerts("refund_landed_late")).toBe(1);
    expect(alerts("external_cancel_detected")).toBe(0);
  });

  it("T<O(DB 취소액이 토스보다 큼) → cancel_amount_mismatch + daily_reconcile_mismatch, 자동 조치 없음", async () => {
    await subscribe();
    const order = h.store.orders()[0];
    h.store.patchOrder(order?.id ?? "", { canceledAmount: 5000, status: "partial_canceled" });
    const run = await dailyTick("2027-01-16T04:40");
    expect(run.body.tossDaily).toMatchObject({ mismatches: 1 });
    expect(alerts("cancel_amount_mismatch")).toBe(1);
    expect(alerts("daily_reconcile_mismatch")).toBe(1);
    expect(h.store.orders()[0]?.canceledAmount).toBe(5000);
    expect(h.store.reports()[0]?.details).toEqual([expect.objectContaining({ kind: "cancel_amount_mismatch" })]);
  });

  it("O≠R(취소액은 맞는데 환불 장부 합계가 다름) → refund_ledger_mismatch", async () => {
    await subscribe();
    const orderId = h.store.orders()[0]?.orderId ?? "";
    h.toss.consoleCancel(orderId, 3000);
    h.store.patchOrder(h.store.orders()[0]?.id ?? "", { canceledAmount: 3000, status: "partial_canceled" });
    await dailyTick("2027-01-16T04:40");
    expect(alerts("refund_ledger_mismatch")).toBe(1);
  });

  it("토스에만 있는 pq_ 주문 → toss_unknown_order, pq_가 아닌 주문은 무시", async () => {
    await subscribe();
    h.toss.markCharged({ billingKey: "k", customerKey: "c", amount: 27000, orderId: "pq_n_ghost000000000000000000000001", orderName: "x", idempotencyKey: "g" });
    h.toss.markCharged({ billingKey: "k", customerKey: "c", amount: 1000, orderId: "other_service_order", orderName: "x", idempotencyKey: "o" });
    const run = await dailyTick("2027-01-16T04:40");
    expect(run.body.tossDaily).toMatchObject({ mismatches: 1 });
    expect(alerts("toss_unknown_order")).toBe(1);
  });

  it("DB는 결제됐는데 토스에 없음 → paid_without_toss", async () => {
    await subscribe();
    const created = await h.store.repo.createOrder({
      orderId: "pq_r_nowhere00000000000000000000001",
      userId: USERS["tok-second"] ?? "",
      subscriptionId: h.store.subscriptions()[0]?.id ?? "",
      kind: "initial",
      periodStart: kst("2027-03-01T00:00"),
      periodEnd: kst("2027-04-01T00:00"),
      amount: 27000,
      orderName: "x",
    });
    if (!("order" in created)) throw new Error("주문 생성 실패");
    h.store.patchOrder(created.order.id, { status: "paid" });
    await dailyTick("2027-01-16T04:40");
    expect(alerts("paid_without_toss")).toBe(1);
  });

  it("429 → partial(30분 뒤 이어서), 3번 연속이면 daily_reconcile_incomplete, 성공하면 연속 초기화", async () => {
    await subscribe();
    h.toss.queueListTransactions({ type: "rate_limited" }, { type: "rate_limited" }, { type: "rate_limited" });
    expect((await dailyTick("2027-01-16T04:40")).body.tossDaily).toMatchObject({ partial: true });
    expect((await dailyTick("2027-01-16T05:00")).body.tossDaily).toBeNull(); // 30분 간격
    expect((await dailyTick("2027-01-16T05:11")).body.tossDaily).toMatchObject({ partial: true });
    expect(alerts("daily_reconcile_incomplete")).toBe(0);
    expect((await dailyTick("2027-01-16T05:42")).body.tossDaily).toMatchObject({ partial: true });
    expect(alerts("daily_reconcile_incomplete")).toBe(1);
    expect((await dailyTick("2027-01-16T06:13")).body.tossDaily).toMatchObject({ partial: false, mismatches: 0 });
    expect(h.store.leases().find((l) => l.name === TOSS_DAILY_LEASE)?.lastResult).toMatchObject({ partialStreak: 0 });
  });

  it("INVALID_TRANSACTION_KEY는 그 창을 1회 처음부터 다시 읽어 완료, 두 번째면 partial", async () => {
    await subscribe();
    h.toss.queueListTransactions({ type: "invalid_transaction_key" });
    expect((await dailyTick("2027-01-16T04:40")).body.tossDaily).toMatchObject({ partial: false, tossTransactions: 1 });
    expect(h.toss.calls.listTransactions).toHaveLength(2);
    h.toss.queueListTransactions({ type: "invalid_transaction_key" }, { type: "invalid_transaction_key" });
    expect((await dailyTick("2027-01-17T04:40")).body.tossDaily).toMatchObject({ partial: true });
  });

  it("페이지 넘김: limit 1000을 꽉 채우면 마지막 transactionKey로 이어서 읽는다", async () => {
    await subscribe();
    const spy = vi.spyOn(h.toss.client, "listTransactions");
    const page = Array.from({ length: 1000 }, (_, i) => ({ transactionKey: `tx${i}`, paymentKey: null, orderId: `other_${i}`, status: "DONE", transactionAt: null, amount: 1, method: null }));
    spy.mockResolvedValueOnce(page).mockResolvedValueOnce([]);
    const run = await dailyTick("2027-01-16T04:40");
    expect(run.body.tossDaily).toMatchObject({ tossTransactions: 1000, partial: false });
    expect(spy.mock.calls[1]?.[0]).toMatchObject({ startingAfter: "tx999", limit: 1000 });
  });

  it("밀린 창은 최대 7일, 하루 단위로 나눠 조회하고 coveredUntil부터 1시간 겹친다", async () => {
    await subscribe();
    h.store.patchLease(TOSS_DAILY_LEASE, { lastResult: { succeededAt: kst("2027-01-01T05:00").toISOString(), coveredUntil: kst("2027-01-01T00:00").toISOString() }, lastFinishedAt: kst("2027-01-01T05:00") });
    const run = await dailyTick("2027-01-16T04:40");
    expect(run.body.tossDaily.windowStart).toBe(new Date(kst("2027-01-16T00:00").getTime() - 7 * DAY).toISOString());
    expect(h.toss.calls.listTransactions).toHaveLength(7);
    expect(h.toss.calls.listTransactions[0]).toMatchObject({ startDate: "2027-01-09T00:00:00", endDate: "2027-01-10T00:00:00" });
    h.store.patchLease(TOSS_DAILY_LEASE, { lastResult: { succeededAt: null, coveredUntil: kst("2027-01-16T00:00").toISOString() }, lastFinishedAt: kst("2027-01-16T05:00") });
    await dailyTick("2027-01-17T04:40");
    expect(h.toss.calls.listTransactions.at(-2)).toMatchObject({ startDate: "2027-01-15T23:00:00", endDate: "2027-01-16T23:00:00" });
  });

  it("다른 실행이 lease를 잡고 있으면 건너뛴다", async () => {
    await subscribe();
    h.store.patchLease(TOSS_DAILY_LEASE, { holder: "other", lockedUntil: kst("2027-01-16T05:30") });
    expect((await dailyTick("2027-01-16T04:40")).body.tossDaily).toBeNull();
    expect(h.toss.calls.listTransactions).toHaveLength(0);
  });

  it("보고서 저장 실패 → [billing-reconcile-daily] 로그는 먼저 남고 daily_reconcile_report_failed 알림, lease 해제", async () => {
    await subscribe();
    h.store.inject("saveReconcileReport", 1);
    const run = await dailyTick("2027-01-16T04:40");
    expect(run.body.tossDaily).toMatchObject({ mismatches: 0, partial: false });
    expect(consoleOutput.some((l) => l.startsWith("[billing-reconcile-daily]"))).toBe(true);
    expect(alerts("daily_reconcile_report_failed")).toBe(1);
    expect(h.store.reports()).toHaveLength(0);
    expect(h.store.leases().find((l) => l.name === TOSS_DAILY_LEASE)).toMatchObject({ holder: null, lockedUntil: null });
  });

  it("개별 조회 중 예외(저장소) → partial이어도 lease는 풀린다", async () => {
    await subscribe();
    h.toss.consoleCancel(h.store.orders()[0]?.orderId ?? "", 1000);
    h.store.inject("syncExternalCancel", 1);
    const run = await dailyTick("2027-01-16T04:40");
    expect(run.body.tossDaily).toMatchObject({ partial: true });
    expect(h.store.leases().find((l) => l.name === TOSS_DAILY_LEASE)).toMatchObject({ holder: null, lockedUntil: null });
    expect(alerts("job_failed")).toBe(1);
    expect((await dailyTick("2027-01-16T05:20")).body.tossDaily).toMatchObject({ partial: false, autoFixed: 1 });
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("§4 갱신 미리보기·결제일 지연 알림·실패 분류", () => {
  async function preview(query = "") {
    return request(h.app).get(`/internal/billing/renewal-preview${query}`).set("Authorization", `Bearer ${TEST_CRON_SECRET}`);
  }

  function billingAt(): number {
    return h.store.subscriptions()[0]?.nextBillingAt?.getTime() ?? 0;
  }

  it("preview는 claim과 같은 예상(ok·no_card)·금액 27,000원·사용자 앞 4자, DB 변경 0", async () => {
    await subscribe();
    await subscribe("tok-second");
    setNow(new Date(billingAt() - 24 * 60 * 60 * 1000));
    await sendWebhook(deletedEvent(billingKeyOf(USERS["tok-second"] ?? "")));
    const before = JSON.stringify([h.store.orders(), h.store.subscriptions()]);
    const res = await preview();
    expect(res.status).toBe(200);
    expect(res.body.summary).toMatchObject({ total: 2, ok: 1, no_card: 1, amount: 27000 });
    const body = res.body as RenewalPreviewResponse;
    expect(body.items.map((i) => i.predicted).sort()).toEqual(["no_card", "ok"]);
    expect(body.items[0]?.user).toMatch(/^.{4}\*\*\*\*$/);
    expect(JSON.stringify(res.body)).not.toContain(ADULT);
    expect(res.body.switches).toMatchObject({ envEnabled: true, configOk: true, dbEnabled: true, dryRun: false, charging: true });
    expect(JSON.stringify([h.store.orders(), h.store.subscriptions()])).toBe(before);
    // 실제 tick 결과가 preview와 같다: ok 1건 청구, no_card 1건 past_due
    setNow(new Date(billingAt() + 3 * 60 * 60 * 1000 + 60_000));
    const ran = await tick();
    expect(ran.body.renewals).toMatchObject({ charged: 1, failed: 1 });
  });

  it("preview 창 기본 72시간·최대 14일, 잘못된 쿼리 400, 시크릿 없으면 401", async () => {
    await subscribe();
    const res = await preview(`?from=${encodeURIComponent(kst("2027-02-03T00:00").toISOString())}&to=${encodeURIComponent(kst("2027-04-01T00:00").toISOString())}`);
    const ranged = res.body as RenewalPreviewResponse;
    expect(new Date(ranged.to).getTime() - new Date(ranged.from).getTime()).toBe(14 * 24 * 60 * 60 * 1000);
    expect(ranged.summary.total).toBe(1);
    const def = (await preview()).body as RenewalPreviewResponse;
    expect(new Date(def.to).getTime() - new Date(def.from).getTime()).toBe(72 * 60 * 60 * 1000);
    expect((await preview("?from=nope")).status).toBe(400);
    expect((await preview(`?from=${kst("2027-02-02T00:00").toISOString()}&to=${kst("2027-02-01T00:00").toISOString()}`)).status).toBe(400);
    expect((await request(h.app).get("/internal/billing/renewal-preview")).status).toBe(401);
  });

  it("dry-run이면 preview는 charging=false, 청구 0", async () => {
    await subscribe();
    h.store.setOpsSettings({ renewalsEnabled: true, renewalDryRun: true });
    setNow(new Date(billingAt() + 3 * 60 * 60 * 1000 + 60_000));
    expect((await preview()).body.switches).toMatchObject({ charging: false, dryRun: true });
    await tick();
    expect(h.toss.actualCharges).toBe(1);
  });

  it("결제일 KST 12:00이 지나도 결제 미반영이면 renewal_overdue 1회(결제일당), 12:00 전·dry-run이면 없음", async () => {
    await subscribe();
    vi.spyOn(h.store.opsRepo, "claimRenewal").mockResolvedValue({ outcome: "busy", orderUuid: null });
    setNow(new Date(billingAt() + 11 * 60 * 60 * 1000));
    await tick();
    expect(alerts("renewal_overdue")).toBe(0);
    h.store.setOpsSettings({ renewalsEnabled: true, renewalDryRun: true });
    setNow(new Date(billingAt() + 12 * 60 * 60 * 1000 + 60_000));
    await tick();
    expect(alerts("renewal_overdue")).toBe(0);
    h.store.setOpsSettings({ renewalsEnabled: true, renewalDryRun: false });
    setNow(new Date(billingAt() + 12 * 60 * 60 * 1000 + 11 * 60_000));
    await tick();
    expect(alerts("renewal_overdue")).toBe(1);
    expect(consoleOutput.find((l) => l.includes('"kind":"renewal_overdue"'))).toContain('"level":"critical"');
    setNow(new Date(billingAt() + 14 * 60 * 60 * 1000));
    await tick();
    expect(alerts("renewal_overdue")).toBe(1);
  });

  it.each([
    [{ type: "decline" as const }, 0, 0],
    [{ type: "decline" as const, code: "INVALID_CARD_EXPIRATION", status: 400 }, 0, 0],
    [{ type: "billing_key_invalid" as const }, 1, 0],
    [{ type: "decline" as const, code: "NOT_MATCHES_CUSTOMER_KEY", status: 400 }, 1, 0],
    [{ type: "decline" as const, code: "BELOW_MINIMUM_AMOUNT", status: 400 }, 0, 1],
    [{ type: "credential_error" as const }, 0, 1],
  ])("갱신 실패 분류 %o → billing_key_invalid %i, system_failure %i, 모두 past_due", async (behavior, billingKeyAlerts, systemAlerts) => {
    await subscribe();
    h.toss.queueCharge(behavior);
    setNow(new Date(billingAt() + 3 * 60 * 60 * 1000 + 60_000));
    await tick();
    expect(h.store.subscriptions()[0]?.status).toBe("past_due");
    expect(alerts("renewal_billing_key_invalid")).toBe(billingKeyAlerts);
    expect(alerts("renewal_system_failure")).toBe(systemAlerts);
  });

  it("DUPLICATED_ORDER_ID(처리됐을 수 있음) → 조회 → paid, 이중 청구 0", async () => {
    await subscribe();
    h.toss.queueCharge({ type: "maybe_processed", charged: true });
    setNow(new Date(billingAt() + 3 * 60 * 60 * 1000 + 60_000));
    const ran = await tick();
    expect(ran.body.renewals).toMatchObject({ charged: 1 });
    expect(h.toss.actualCharges).toBe(2);
    expect(alerts("renewal_system_failure")).toBe(0);
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("§5 tick_gap·알림 집계", () => {
  it("직전 tick 종료가 30분 넘게 전이면 tick_gap(warn) 1회", async () => {
    await tick();
    setNow(new Date(h.now().getTime() + 20 * 60 * 1000));
    await tick();
    expect(alerts("tick_gap")).toBe(0);
    setNow(new Date(h.now().getTime() + 31 * 60 * 1000));
    await tick();
    expect(alerts("tick_gap")).toBe(1);
    expect(consoleOutput.find((l) => l.includes('"kind":"tick_gap"'))).toContain('"level":"warn"');
  });

  it("서로 다른 단계의 job_failed는 각각 나가고(합치지 않음), 같은 단계의 반복만 10분 뒤 flush 요약(repeat)", async () => {
    h.store.inject("listStaleInflightOrders", 1);
    h.store.inject("listDueRenewals", 1);
    await tick();
    expect(alerts("job_failed")).toBe(2);
    setNow(new Date(h.now().getTime() + 5 * 60 * 1000));
    h.store.inject("listDueRenewals", 1);
    await tick();
    expect(alerts("job_failed")).toBe(2);
    setNow(new Date(h.now().getTime() + 10 * 60 * 1000));
    await tick();
    const summaries = consoleOutput.filter((l) => l.includes('"kind":"job_failed"') && l.includes('"repeat":1'));
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toContain("(renewals)");
  });

  it("웹훅 재처리 시도 상한 소진 → webhook_retry_exhausted 1회, 이후 대상에서 빠진다", async () => {
    await subscribe();
    const key = billingKeyOf(ADULT);
    h.store.patchMethod(h.store.methods()[0]?.id ?? "", { billingKeyFingerprint: null });
    // 백필을 막아 계속 pending_backfill로 남게 한다.
    vi.spyOn(h.store.opsRepo, "listMethodsWithoutFingerprint").mockResolvedValue([]);
    await sendWebhook(deletedEvent(key));
    const id = h.store.webhooks()[0]?.id ?? "";
    expect(h.store.webhooks()[0]).toMatchObject({ outcome: "pending_backfill", attempts: 1 });
    h.store.patchWebhook(id, { attempts: 19 });
    setNow(new Date(h.now().getTime() + 11 * 60 * 1000));
    await tick();
    expect(h.store.webhooks()[0]).toMatchObject({ status: "failed", attempts: 20 });
    expect(alerts("webhook_retry_exhausted")).toBe(1);
    setNow(new Date(h.now().getTime() + 11 * 60 * 1000));
    await tick();
    expect(h.store.webhooks()[0]?.attempts).toBe(20);
    expect(alerts("webhook_retry_exhausted")).toBe(1);
  });
});
