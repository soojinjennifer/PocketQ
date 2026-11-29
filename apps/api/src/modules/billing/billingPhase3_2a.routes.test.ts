/**
 * 결제 Phase 3-2a 핫픽스 통합 테스트(계획 `.omc/plans/billing_phase3_2.md` §1·§5·§7 15·29~32).
 * 실제 createApp + 실제 라우터, 메모리 저장소, fakeTossClient(또는 fetch를 가짜로 둔 tossHttpClient), 시간 이동 시계. 실제 토스 호출 없음.
 */
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { kst } from "../../test-support/billingFixtures";
import { createHarness, TEST_ADMIN_TOKEN, TEST_CRON_SECRET, type Harness, type HarnessOptions } from "../../test-support/billingPhase2Harness";
import { createTossHttpClient } from "../../infrastructure/payments/toss/tossHttpClient";
import { TossNetworkError, type TossPayment } from "../../infrastructure/payments/toss/tossClient";
import type { ApplyRefundResult } from "../../infrastructure/persistence/billingOpsRepository";
import { TICK_TIME_BUDGET_MS } from "./billingJobs";
import { RENEWAL_CHARGE_WORST_MS } from "./renewalService";

const getUserMock = vi.fn();

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ auth: { getUser: getUserMock } })),
}));

let userSeq = 0;
let USERS: Record<string, string> = {};
let ADMIN = "";

function nextUsers(): void {
  userSeq += 1;
  const n = String(userSeq).padStart(8, "0");
  USERS = {
    "tok-adult": `e${n.slice(1)}-0000-4000-8000-000000000021`,
    "tok-second": `f${n.slice(1)}-0000-4000-8000-000000000022`,
    "tok-third": `a${n.slice(1)}-0000-4000-8000-000000000023`,
    "tok-admin": `c${n.slice(1)}-0000-4000-8000-000000000024`,
  };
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
  return `auth-key-P32A-RAW-${authSeq}`;
}

async function startCheckout(token = "tok-adult") {
  await request(h.app).post("/api/billing/age-declaration").set(auth(token)).send({ declaration: "adult_19_plus" });
  const start = await request(h.app)
    .post("/api/billing/checkout/start")
    .set(auth(token))
    .send({ planId: "basic_monthly", agreeRecurring: true, agreeTermsRefund: true, shownNextBillingDate: "2027-02-15" });
  expect(start.status).toBe(200);
  return start.body as { checkoutId: string; customerKey: string };
}

async function subscribe(token = "tok-adult") {
  const { checkoutId, customerKey } = await startCheckout(token);
  const confirmed = await request(h.app).post("/api/billing/checkout/confirm").set(auth(token)).send({ checkoutId, authKey: newAuthKey(), customerKey });
  expect(confirmed.body.outcome).toBe("succeeded");
}

async function tick() {
  return request(h.app).post("/internal/billing/tick").set("Authorization", `Bearer ${TEST_CRON_SECRET}`);
}

/** 모든 요청에 200 + 빈 본문을 주는 실제 HTTP 어댑터(fetch만 가짜). */
function emptyBodyClient() {
  return createTossHttpClient({ secretKey: "test_sk_FAKE", baseUrl: "https://toss.invalid", fetchImpl: () => Promise.resolve(new Response(null, { status: 200 })) });
}
const emptyBodyDeleteClient = emptyBodyClient;

async function adminRefundCall(idempotencyKey: string, orderId = h.store.orders()[0]?.orderId ?? "") {
  return request(h.app)
    .post("/admin/billing/refund")
    .set({ "X-Admin-Token": TEST_ADMIN_TOKEN, ...auth("tok-admin") })
    .send({ orderId, reason: "테스트", entitlementAction: "revoke_now", idempotencyKey });
}

describe("T5 빌링키 삭제 — 빈 본문 성공·404 성공·1회 재시도", () => {
  async function failSaveAndConfirm() {
    const { checkoutId, customerKey } = await startCheckout();
    h.store.inject("insertBillingMethod", 1);
    const res = await request(h.app).post("/api/billing/checkout/confirm").set(auth("tok-adult")).send({ checkoutId, authKey: newAuthKey(), customerKey });
    expect(res.status).toBe(500);
  }

  it("삭제 200 + 빈 본문(실제 HTTP 어댑터 경로) → 성공, orphan 알림 없음(§7-29)", async () => {
    const http = emptyBodyDeleteClient();
    const spy = vi.spyOn(h.toss.client, "deleteBillingKey").mockImplementation((billingKey) => http.deleteBillingKey(billingKey));
    await failSaveAndConfirm();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(alerts("orphan_billing_key")).toBe(0);
  });

  it("삭제 404 NOT_FOUND_BILLING → 이미 없음(성공), 재시도·알림 없음", async () => {
    h.toss.queueDelete({ type: "not_found" });
    await failSaveAndConfirm();
    expect(h.toss.calls.deleteBillingKey).toHaveLength(1);
    expect(alerts("orphan_billing_key")).toBe(0);
  });

  it("삭제 5xx 1회 → 재시도로 성공, 알림 없음 / 두 번 실패(5xx·타임아웃) → 알림 1건", async () => {
    h.toss.queueDelete({ type: "server_error" });
    await failSaveAndConfirm();
    expect(h.toss.calls.deleteBillingKey).toHaveLength(2);
    expect(alerts("orphan_billing_key")).toBe(0);

    setup();
    h.toss.queueDelete({ type: "server_error" }, { type: "timeout" });
    await failSaveAndConfirm();
    expect(h.toss.calls.deleteBillingKey).toHaveLength(2);
    expect(alerts("orphan_billing_key")).toBe(1);
    expect(consoleOutput.join("\n")).not.toContain("fake_billing_key_SECRET_");
  });

  it("카드 변경 저장 실패 → 삭제 5xx 1회는 재시도로 정리, 알림 없음", async () => {
    await subscribe();
    const started = await request(h.app).post("/api/billing/card/change/start").set(auth("tok-adult"));
    const { changeId, customerKey } = started.body as { changeId: string; customerKey: string };
    h.store.inject("insertDetachedBillingMethod", 1);
    h.toss.queueDelete({ type: "server_error" });
    const res = await request(h.app).post("/api/billing/card/change/confirm").set(auth("tok-adult")).send({ changeId, authKey: newAuthKey(), customerKey });
    expect(res.status).toBe(500);
    expect(h.toss.calls.deleteBillingKey).toHaveLength(2);
    expect(alerts("orphan_billing_key")).toBe(0);
  });
});

describe("T3-f 빌링키 발급 중 429·409 → PROVIDER_ERROR(502), 카드 재등록 안내 아님", () => {
  it("checkout 429 → 502 billing_provider_error", async () => {
    const { checkoutId, customerKey } = await startCheckout();
    h.toss.queueIssue({ type: "fail", status: 429, code: "TOO_MANY_REQUESTS", message: "too many" });
    const res = await request(h.app).post("/api/billing/checkout/confirm").set(auth("tok-adult")).send({ checkoutId, authKey: newAuthKey(), customerKey });
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe("billing_provider_error");
    expect(h.toss.actualCharges).toBe(0);
  });

  it("card change 409 → 502 billing_provider_error / 일반 4xx는 여전히 auth_failed", async () => {
    await subscribe();
    const first = (await request(h.app).post("/api/billing/card/change/start").set(auth("tok-adult"))).body as { changeId: string; customerKey: string };
    h.toss.queueIssue({ type: "fail", status: 409, code: "IDEMPOTENT_REQUEST_PROCESSING", message: "processing" });
    const res = await request(h.app).post("/api/billing/card/change/confirm").set(auth("tok-adult")).send({ ...first, authKey: newAuthKey() });
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe("billing_provider_error");

    const second = (await request(h.app).post("/api/billing/card/change/start").set(auth("tok-adult"))).body as { changeId: string; customerKey: string };
    h.toss.queueIssue({ type: "fail", status: 400, code: "INVALID_CARD_NUMBER" });
    const rejected = await request(h.app).post("/api/billing/card/change/confirm").set(auth("tok-adult")).send({ ...second, authKey: newAuthKey() });
    expect(rejected.body).toMatchObject({ outcome: "auth_failed", failure: { code: "INVALID_CARD_NUMBER" } });
  });
});

describe("T3-a '처리됐을 수 있음' 4xx → unknown → 조회로 확정(§7-31)", () => {
  it("첫 결제 DUPLICATED_ORDER_ID → 조회 DONE → succeeded(청구 1)", async () => {
    const { checkoutId, customerKey } = await startCheckout();
    h.toss.queueCharge({ type: "maybe_processed" });
    const res = await request(h.app).post("/api/billing/checkout/confirm").set(auth("tok-adult")).send({ checkoutId, authKey: newAuthKey(), customerKey });
    expect(res.body.outcome).toBe("succeeded");
    expect(h.toss.actualCharges).toBe(1);
    expect(h.toss.calls.lookup.length).toBeGreaterThanOrEqual(1);
    expect(h.store.orders()[0]?.status).toBe("paid");
  });

  it("갱신 DUPLICATED_ORDER_ID·409 처리 중 → 조회 DONE → paid, 이중 청구 0", async () => {
    await subscribe();
    h.toss.queueCharge({ type: "maybe_processed" });
    h.setNow(kst("2027-02-15T03:00"));
    const due = await tick();
    expect(due.body.renewals).toMatchObject({ due: 1, charged: 1, failed: 0 });
    expect(h.store.orders().find((o) => o.kind === "renewal")?.status).toBe("paid");
    expect(h.toss.actualCharges).toBe(2);

    h.toss.queueCharge({ type: "processing_409" });
    h.setNow(kst("2027-03-15T03:00"));
    const next = await tick();
    expect(next.body.renewals).toMatchObject({ due: 1, charged: 1, failed: 0 });
    expect(h.toss.actualCharges).toBe(3);
    expect(alerts("renewal_system_failure")).toBe(0);
  });

  it("이미 처리 중(ALREADY_PROCESSING_REQUEST)인데 토스에 결제가 없으면 바로 실패로 확정하지 않는다", async () => {
    await subscribe();
    h.toss.queueCharge({ type: "maybe_processed", code: "ALREADY_PROCESSING_REQUEST", charged: false });
    h.setNow(kst("2027-02-15T03:00"));
    const due = await tick();
    expect(due.body.renewals).toMatchObject({ due: 1, charged: 0, failed: 0, unknown: 1 });
    expect(h.toss.actualCharges).toBe(1);
  });
});

describe("T1-a tick 시간 예산 480초 — 65초 지연에서 새 청구를 미루고 이중 청구 0(§7-30)", () => {
  it("예산을 넘길 청구는 시작하지 않고 다음 tick이 이어서 한다", async () => {
    expect(TICK_TIME_BUDGET_MS).toBe(480_000);
    for (const token of ["tok-adult", "tok-second", "tok-third"]) await subscribe(token);
    expect(h.toss.actualCharges).toBe(3);
    const advance = (ms: number) => h.setNow(new Date(h.now().getTime() + ms));

    expect(RENEWAL_CHARGE_WORST_MS).toBe(95_000);
    // 첫 tick만 앞 단계(대사·만료)가 330초 걸렸고, 토스 승인이 매번 65초 걸린다(타임아웃 직전 응답).
    const listDue = h.store.opsRepo.listDueRenewals.bind(h.store.opsRepo);
    let slowOnce = true;
    vi.spyOn(h.store.opsRepo, "listDueRenewals").mockImplementation((...args) => {
      if (slowOnce) advance(330_000);
      slowOnce = false;
      return listDue(...args);
    });
    const charge = h.toss.client.chargeBilling.bind(h.toss.client);
    vi.spyOn(h.toss.client, "chargeBilling").mockImplementation(async (input) => {
      advance(65_000);
      return charge(input);
    });

    h.setNow(kst("2027-02-15T03:00"));
    const first = await tick();
    // 330s+95 ≤ 480 → 1건(395s) → 395+95 > 480 → 나머지 2건은 미룬다(승인 65초만 셌다면 2건째를 시작했을 것).
    expect(first.body.renewals).toMatchObject({ due: 3, charged: 1, skipped: 2 });
    expect(h.store.orders().filter((o) => o.kind === "renewal")).toHaveLength(1);
    expect(consoleOutput.some((line) => line.includes("tick 시간 예산"))).toBe(true);

    advance(10 * 60 * 1000);
    const second = await tick();
    expect(second.body.renewals).toMatchObject({ due: 2, charged: 2 });
    const renewals = h.store.orders().filter((o) => o.kind === "renewal");
    expect(renewals).toHaveLength(3);
    expect(new Set(renewals.map((o) => o.orderId)).size).toBe(3);
    expect(renewals.every((o) => o.status === "paid")).toBe(true);
    expect(h.toss.actualCharges).toBe(6);
    expect(h.store.leases()[0]).toMatchObject({ holder: null, lockedUntil: null });
  });
});

describe("§5 미확정 환불 이중 알림 수정", () => {
  async function adminRefund(idempotencyKey: string) {
    const orderId = h.store.orders()[0]?.orderId ?? "";
    return request(h.app)
      .post("/admin/billing/refund")
      .set({ "X-Admin-Token": TEST_ADMIN_TOKEN, ...auth("tok-admin") })
      .send({ orderId, reason: "테스트", entitlementAction: "revoke_now", idempotencyKey });
  }

  /** 다음 n번의 결제 조회를 모두 도착할 때까지 붙잡아 두 실행이 같은 판단을 동시에 하게 만든다. */
  function holdLookups(n: number): void {
    const original = h.toss.client.getPaymentByOrderId.bind(h.toss.client);
    const waiting: (() => void)[] = [];
    vi.spyOn(h.toss.client, "getPaymentByOrderId").mockImplementation(async (orderId) => {
      if (waiting.length < n - 1) {
        await new Promise<void>((resolve) => waiting.push(resolve));
      } else {
        for (const release of waiting.splice(0)) release();
      }
      return original(orderId);
    });
  }

  it("관리자 같은 키 재호출과 tick이 동시에 14일 기한 해제 → refund_unresolved_expired 1건(applied 조건, 3-2 §1.1)", async () => {
    await subscribe();
    const start = h.now().getTime();
    vi.spyOn(h.toss.client, "cancelPayment").mockRejectedValue(new TossNetworkError("timeout", "응답 없음"));
    expect((await adminRefund("refund-key-c-0001")).body.status).toBe("unknown");
    h.setNow(new Date(start + 14 * 24 * 60 * 60 * 1000 + 60 * 1000));
    holdLookups(2);
    const [admin] = await Promise.all([adminRefund("refund-key-c-0001"), tick()]);
    expect([200, 502]).toContain(admin.status);
    expect(h.store.refunds()[0]).toMatchObject({ status: "failed", errorCode: "UNRESOLVED_EXPIRED" });
    expect(alerts("refund_unresolved_expired")).toBe(1);
    // 기한 뒤에는 다시 보내지 않는다(첫 요청 1회뿐).
    expect(h.toss.calls.cancel).toHaveLength(0);
    expect(h.toss.actualCancels).toBe(0);
  });

  it("중복 승인 자동 취소가 기한 해제되면 알림은 duplicate_refund_failed 1건뿐", async () => {
    await subscribe();
    const paid = h.store.orders()[0];
    if (!paid) throw new Error("주문 없음");
    const created = await h.store.repo.createOrder({
      orderId: "pq_r_duplicate0000000000000000000032",
      userId: USERS["tok-adult"] ?? "",
      subscriptionId: paid.subscriptionId,
      kind: "initial",
      periodStart: new Date(paid.periodStart.getTime() + 1000),
      periodEnd: paid.periodEnd,
      amount: 27000,
      orderName: "중복",
    });
    if (!("order" in created)) throw new Error("주문 생성 실패");
    h.store.patchOrder(created.order.id, { status: "failed", recheckUntil: new Date(h.now().getTime() + 2 * 60 * 60 * 1000) });
    h.toss.markCharged({ billingKey: "k", customerKey: "c", amount: 27000, orderId: created.order.orderId, orderName: "중복", idempotencyKey: created.order.orderId });
    const cancelSpy = vi.spyOn(h.toss.client, "cancelPayment").mockRejectedValue(new TossNetworkError("timeout", "응답 없음"));
    const start = h.now().getTime();
    const DAY = 24 * 60 * 60 * 1000;
    for (const at of [5 * 60 * 1000, 20 * 60 * 1000, 2 * DAY, 15 * DAY, 15 * DAY + 10 * 60 * 1000]) {
      h.setNow(new Date(start + at));
      await tick();
    }
    const dupRefund = h.store.refunds().find((r) => r.paymentOrderId === created.order.id);
    expect(dupRefund).toMatchObject({ status: "failed", errorCode: "UNRESOLVED_EXPIRED" });
    expect(alerts("duplicate_refund_failed")).toBe(1);
    expect(alerts("refund_unresolved_expired")).toBe(0);
    // 첫 요청 + 재전송(20분·2일) — 모두 같은 키. 기한 뒤에는 보내지 않는다.
    expect(new Set(cancelSpy.mock.calls.map((call) => call[1].idempotencyKey)).size).toBe(1);
    expect(cancelSpy.mock.calls.length).toBe(3);
  });
});

describe("T6 cancelStatus — DONE이 아닌 취소는 환불 반영으로 세지 않는다", () => {
  it("조회 결과의 cancels 중 DONE이 아닌 건은 합산하지 않아 done으로 확정하지 않는다", async () => {
    await subscribe();
    h.toss.queueCancel({ type: "timeout_before_cancel" });
    const orderId = h.store.orders()[0]?.orderId ?? "";
    const original = h.toss.client.getPaymentByOrderId.bind(h.toss.client);
    vi.spyOn(h.toss.client, "getPaymentByOrderId").mockImplementation(async (id) => {
      const payment: TossPayment = await original(id);
      return { ...payment, cancels: [{ transactionKey: "tx-pending", cancelAmount: 27000, canceledAt: null, cancelStatus: "IN_PROGRESS" }] };
    });
    const res = await request(h.app)
      .post("/admin/billing/refund")
      .set({ "X-Admin-Token": TEST_ADMIN_TOKEN, ...auth("tok-admin") })
      .send({ orderId, reason: "테스트", entitlementAction: "revoke_now", idempotencyKey: "refund-key-s-0001" });
    expect(res.body.status).toBe("unknown");
    expect(h.store.orders()[0]?.canceledAmount).toBe(0);
  });
});

describe("빈 2xx 본문은 삭제에서만 성공 — JSON 엔드포인트는 invalid_response → unknown → 조회(QA MEDIUM)", () => {
  it("결제 승인 200 + 빈 본문 → paid로 단정하지 않고 unknown → 조회(processing)", async () => {
    const http = emptyBodyClient();
    vi.spyOn(h.toss.client, "chargeBilling").mockImplementation((input) => http.chargeBilling(input));
    const { checkoutId, customerKey } = await startCheckout();
    const res = await request(h.app).post("/api/billing/checkout/confirm").set(auth("tok-adult")).send({ checkoutId, authKey: newAuthKey(), customerKey });
    expect(res.body.outcome).toBe("processing");
    expect(h.store.orders()[0]?.status).toBe("unknown");
    expect(h.toss.calls.lookup.length).toBeGreaterThanOrEqual(1);
  });

  it("취소 200 + 빈 본문 → done·refunded가 아니라 unknown(토스 취소 0)", async () => {
    await subscribe();
    const http = emptyBodyClient();
    vi.spyOn(h.toss.client, "cancelPayment").mockImplementation((paymentKey, input) => http.cancelPayment(paymentKey, input));
    const res = await adminRefundCall("refund-key-e-0001");
    expect(res.body.status).toBe("unknown");
    expect(h.store.refunds()[0]?.status).toBe("unknown");
    expect(h.store.orders()[0]).toMatchObject({ status: "paid", canceledAmount: 0 });
    expect(h.store.subscriptions()[0]?.status).toBe("active");
    expect(h.toss.calls.lookup.length).toBeGreaterThanOrEqual(1);
  });

  it("조회·취소 200 + 빈 본문 → '취소 없음'으로 읽지 않는다: 재전송·14일 기한에도 해제하지 않고 unknown 유지", async () => {
    await subscribe();
    const start = h.now().getTime();
    h.toss.queueCancel({ type: "timeout_before_cancel" });
    expect((await adminRefundCall("refund-key-e-0002")).body.status).toBe("unknown");
    const http = emptyBodyClient();
    vi.spyOn(h.toss.client, "getPaymentByOrderId").mockImplementation((orderId) => http.getPaymentByOrderId(orderId));
    vi.spyOn(h.toss.client, "cancelPayment").mockImplementation((paymentKey, input) => http.cancelPayment(paymentKey, input));
    h.setNow(new Date(start + 31 * 60 * 1000));
    await tick();
    expect((await adminRefundCall("refund-key-e-0002")).body.status).toBe("unknown");
    expect(h.store.refunds()[0]?.status).toBe("unknown");
    h.setNow(new Date(start + 15 * 24 * 60 * 60 * 1000));
    await tick();
    expect(h.store.refunds()[0]?.status).toBe("unknown");
    expect(alerts("refund_unresolved_expired")).toBe(0);
  });

  it("빈 본문 삭제는 여전히 성공", async () => {
    await expect(emptyBodyClient().deleteBillingKey("BK")).resolves.toBeUndefined();
  });
});

describe("환불 전이 판정(transitioned·applied) — 동시 정리 시 결과·알림", () => {
  function notApplied(status: "failed" | "done"): ApplyRefundResult {
    return { applied: false, status, orderStatus: status === "done" ? "canceled" : "paid", canceledAmount: status === "done" ? 27000 : 0, subscriptionStatus: status === "done" ? "refunded" : "active", entitlementDowngraded: false };
  }

  /** 같은 기간 중복 승인 상태를 직접 만든다(대사가 다음 tick에 자동 전액 취소를 시도한다). */
  async function makeDuplicateState(paymentKey: string | null) {
    await subscribe();
    const paid = h.store.orders()[0];
    if (!paid) throw new Error("주문 없음");
    const created = await h.store.repo.createOrder({
      orderId: "pq_r_duplicate0000000000000000000033",
      userId: USERS["tok-adult"] ?? "",
      subscriptionId: paid.subscriptionId,
      kind: "initial",
      periodStart: new Date(paid.periodStart.getTime() + 1000),
      periodEnd: paid.periodEnd,
      amount: 27000,
      orderName: "중복",
    });
    if (!("order" in created)) throw new Error("주문 생성 실패");
    const dup = created.order;
    h.toss.markCharged({ billingKey: "k", customerKey: "c", amount: 27000, orderId: dup.orderId, orderName: "중복", idempotencyKey: dup.orderId });
    h.store.patchOrder(dup.id, { status: "duplicate", attention: "duplicate_paid", approvedAmount: 27000, paymentKey });
    return dup;
  }

  it("NO_PAYMENT_KEY: 이 호출이 failed로 바꿨으면 duplicate_refund_failed 1건, 다른 호출이 먼저 바꿨으면 0건", async () => {
    for (const applied of [true, false]) {
      vi.restoreAllMocks();
      captureConsole();
      setup();
      const dup = await makeDuplicateState(null);
      const original = h.toss.client.getPaymentByOrderId.bind(h.toss.client);
      vi.spyOn(h.toss.client, "getPaymentByOrderId").mockImplementation(async (orderId) => ({ ...(await original(orderId)), paymentKey: null }));
      if (!applied) vi.spyOn(h.store.opsRepo, "applyRefund").mockResolvedValueOnce(notApplied("failed"));
      await tick();
      expect(h.toss.calls.cancel).toHaveLength(0);
      expect(alerts("duplicate_refund_failed")).toBe(applied ? 1 : 0);
      expect(h.store.orders().find((o) => o.id === dup.id)?.attention).toBe(applied ? "duplicate_refund_failed" : "duplicate_paid");
    }
  });

  it("취소 4xx: applied=false이고 DB가 failed면 알림 0, DB가 이미 done이면 done(중복 자동 취소 완료 알림)", async () => {
    const dupA = await makeDuplicateState("pay_pq_r_duplicate0000000000000000000033");
    h.toss.queueCancel({ type: "reject", code: "NOT_CANCELABLE_PAYMENT" });
    vi.spyOn(h.store.opsRepo, "applyRefund").mockResolvedValueOnce(notApplied("failed"));
    await tick();
    expect(h.toss.calls.cancel).toHaveLength(1);
    expect(alerts("duplicate_refund_failed")).toBe(0);
    expect(h.store.orders().find((o) => o.id === dupA.id)?.attention).toBe("duplicate_paid");

    vi.restoreAllMocks();
    captureConsole();
    setup();
    await makeDuplicateState("pay_pq_r_duplicate0000000000000000000033");
    h.toss.queueCancel({ type: "reject", code: "NOT_CANCELABLE_PAYMENT" });
    vi.spyOn(h.store.opsRepo, "applyRefund").mockResolvedValueOnce(notApplied("done"));
    await tick();
    expect(alerts("duplicate_refund_failed")).toBe(0);
    expect(consoleOutput.some((line) => line.includes('"kind":"duplicate_paid"') && line.includes("자동 전액 취소 완료"))).toBe(true);
  });

  it("관리자 환불 4xx 뒤 다른 호출이 이미 done으로 정리했으면 200 done", async () => {
    await subscribe();
    h.toss.queueCancel({ type: "reject", code: "NOT_CANCELABLE_PAYMENT" });
    vi.spyOn(h.store.opsRepo, "applyRefund").mockResolvedValueOnce(notApplied("done"));
    const res = await adminRefundCall("refund-key-t-0001");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("done");
  });

  it("14일 기한 해제 때 다른 호출이 이미 done으로 정리했으면 200 done, 알림 없음", async () => {
    await subscribe();
    const start = h.now().getTime();
    h.toss.queueCancel({ type: "timeout_before_cancel" });
    expect((await adminRefundCall("refund-key-t-0002")).body.status).toBe("unknown");
    h.setNow(new Date(start + 14 * 24 * 60 * 60 * 1000 + 60 * 1000));
    vi.spyOn(h.store.opsRepo, "applyRefund").mockResolvedValueOnce(notApplied("done"));
    const res = await adminRefundCall("refund-key-t-0002");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "done", canceledAmount: 27000 });
    expect(alerts("refund_unresolved_expired")).toBe(0);
  });

  it("transactionKey는 마지막 DONE(또는 상태 없음) 취소의 키다", async () => {
    await subscribe();
    const original = h.toss.client.cancelPayment.bind(h.toss.client);
    vi.spyOn(h.toss.client, "cancelPayment").mockImplementation(async (paymentKey, input) => {
      const payment = await original(paymentKey, input);
      return { ...payment, cancels: [...(payment.cancels ?? []), { transactionKey: "tx-not-done", cancelAmount: 0, canceledAt: null, cancelStatus: "IN_PROGRESS" }] };
    });
    const res = await adminRefundCall("refund-key-t-0003");
    expect(res.body.status).toBe("done");
    expect(h.store.refunds()[0]?.transactionKey).toBe("fake_tx_1");
  });
});
