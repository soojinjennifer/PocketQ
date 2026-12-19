/**
 * 결제 3A Apple 인앱결제 API 통합 테스트(계획 §7). 실제 createApp + 실제 라우터·가드, 메모리 저장소(3A RPC 흉내),
 * 가짜 App Store(`fakeAppleWorld` — 응답 JWS를 테스트 PKI로 서명)와 **실제 라이브러리 검증기**(테스트 루트, 온라인 검사 끔).
 * 실제 Apple·토스·Supabase 호출 없음.
 */
import type { PaymentHistoryResponse } from "shared-types";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signJws, SIGNERS, TEST_PRODUCT_ID, transactionPayload } from "../../../test-support/apple/appleJwsFixtures";
import { kst } from "../../../test-support/billingFixtures";
import { createHarness, TEST_ADMIN_TOKEN, TEST_CRON_SECRET, type Harness, type HarnessOptions } from "../../../test-support/billingPhase2Harness";
import { APPLE_PAYMENT_FAILED_MESSAGE } from "../entitlement";
import { NOTIFICATION_MAX_ATTEMPTS } from "./appleNotificationService";

const getUserMock = vi.fn();

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ auth: { getUser: getUserMock } })),
}));

let userSeq = 0;
let USERS: Record<string, string> = {};
let A = "";
let B = "";
let MINOR = "";
let ADMIN = "";

function nextUsers(): void {
  userSeq += 1;
  const n = String(userSeq).padStart(8, "0");
  USERS = {
    "tok-a": `a${n.slice(1)}-0000-4000-8000-00000000a0a1`,
    "tok-b": `b${n.slice(1)}-0000-4000-8000-00000000b0b1`,
    "tok-minor": `c${n.slice(1)}-0000-4000-8000-00000000c0c1`,
    "tok-admin": `d${n.slice(1)}-0000-4000-8000-00000000d0d1`,
  };
  A = USERS["tok-a"] ?? "";
  B = USERS["tok-b"] ?? "";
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

function alerts(kind: string): number {
  return consoleOutput.filter((line) => line.startsWith("[billing-alert]") && line.includes(`"kind":"${kind}"`)).length;
}

const NOW = kst("2027-01-15T14:00");
const DAY = 24 * 60 * 60 * 1000;

function setup(options: HarnessOptions = {}): void {
  h = createHarness({ now: NOW, adminUserIds: [ADMIN], apple: {}, ...options });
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

async function declare(token: string, declaration: "adult_19_plus" | "minor_under_19" = "adult_19_plus") {
  const res = await request(h.app).post("/api/billing/age-declaration").set(auth(token)).send({ declaration });
  expect(res.status).toBe(200);
}

async function eligibility(token = "tok-a") {
  return request(h.app).get("/api/billing/apple/purchase-eligibility").set(auth(token));
}

async function customerKey(userId: string): Promise<string> {
  return h.store.repo.ensureCustomerKey(userId);
}

async function postTx(token: string, signedTransaction: string) {
  return request(h.app).post("/api/billing/apple/transactions").set(auth(token)).send({ signedTransaction, source: "purchase" });
}

/** 앱 구매 흐름: StoreKit 구매(가짜) → 서버에 거래 전달. */
async function buy(token = "tok-a", o: { environment?: "Production" | "Sandbox"; autoRenew?: 0 | 1; userId?: string } = {}) {
  const userId = o.userId ?? USERS[token] ?? "";
  const purchase = h.apple.world.purchase({
    appAccountToken: await customerKey(userId),
    environment: o.environment ?? "Production",
    purchaseDate: h.now(),
    expiresDate: new Date(h.now().getTime() + 31 * DAY),
    autoRenew: o.autoRenew ?? 1,
  });
  const res = await postTx(token, purchase.signedTransaction);
  return { ...purchase, res };
}

async function notify(signedPayload: string) {
  return request(h.app).post("/api/billing/apple/notifications").send({ signedPayload });
}

async function send(type: string, otid: string, o: Parameters<Harness["apple"]["world"]["notification"]>[2] = {}) {
  const n = h.apple.world.notification(type, otid, o);
  const res = await notify(n.signedPayload);
  return { ...n, res };
}

async function status(token = "tok-a") {
  return request(h.app).get("/api/billing/status").set(auth(token));
}

async function tick() {
  return request(h.app).post("/internal/billing/tick").set("Authorization", `Bearer ${TEST_CRON_SECRET}`);
}

function appleSub(userId = A) {
  return h.store.subscriptions().find((s) => s.userId === userId && s.provider === "apple");
}

async function approveGuardian(token: string) {
  await request(h.app).post("/api/billing/guardian-consents").set(auth(token)).send({ guardianName: "김보호", relation: "mother", email: "guardian@example.com" });
  const consentToken = h.notifier.lastConsentToken();
  const res = await request(h.app).post(`/api/guardian-consents/${consentToken}/decision`).send({ decision: "approve", guardianNameConfirm: "김보호" });
  expect(res.status).toBe(200);
}

// ───────────────────────────────────────────────────────────────────────────

describe("설정 닫힘(기본) — env APPLE_IAP_SERVER_ENABLED 미설정", () => {
  beforeEach(() => {
    h = createHarness({ now: NOW, adminUserIds: [ADMIN] });
    for (const id of Object.values(USERS)) h.store.addUser(id, { trialEndsAt: kst("2027-01-10T10:00") });
  });

  it("사용자 엔드포인트 403 apple_iap_disabled, 알림 503, 관리자 403, tick의 apple은 null", async () => {
    expect((await eligibility()).body.error.code).toBe("apple_iap_disabled");
    const tx = await postTx("tok-a", "a.b.c");
    expect(tx.status).toBe(403);
    expect(tx.body.error.code).toBe("apple_iap_disabled");
    const n = await notify("a.b.c");
    expect(n.status).toBe(503);
    const admin = await request(h.app)
      .post("/admin/billing/apple/test-notification")
      .set({ "X-Admin-Token": TEST_ADMIN_TOKEN, ...auth("tok-admin") })
      .send({ environment: "Sandbox" });
    expect(admin.status).toBe(403);
    expect((await tick()).body.apple).toBeNull();
    expect(h.apple.world.calls).toHaveLength(0);
  });
});

describe("구매 자격 확인·결제 전 고지(§4.1·§4.2)", () => {
  it("성인: 200 + appAccountToken = customer_key, purchase-start가 Apple 동의(display price)를 남긴다", async () => {
    await declare("tok-a");
    const res = await eligibility();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      productId: TEST_PRODUCT_ID,
      appAccountToken: await customerKey(A),
      termsVersion: "terms-v1.2",
      refundPolicyVersion: "refund-v1",
      shownInterval: "month",
      guardian: null,
    });
    const start = await request(h.app)
      .post("/api/billing/apple/purchase-start")
      .set(auth("tok-a"))
      .send({ productId: TEST_PRODUCT_ID, shownAmount: 27000, displayPrice: "₩27,000", agreements: { terms: true, autoRenew: true, refund: true } });
    expect(start.status).toBe(200);
    const consent = h.store.consents().find((c) => c.id === start.body.consentId);
    expect(consent).toMatchObject({ provider: "apple", shownDisplayPrice: "₩27,000", appleProductId: TEST_PRODUCT_ID, shownAmount: 27000 });
    // Apple 동의는 토스 재결제 동의 재사용에 섞이지 않는다.
    expect(await h.store.repo.getLatestConsent(A)).toBeNull();
  });

  it("purchase-start(P1b): IP·UA를 보내도 저장하지 않고, paid_subscription(provider apple) 1건", async () => {
    await declare("tok-a");
    const start = await request(h.app)
      .post("/api/billing/apple/purchase-start")
      .set(auth("tok-a"))
      .set("User-Agent", "SecretBrowser/9.9")
      .set("X-Forwarded-For", "198.51.100.77")
      .send({ productId: TEST_PRODUCT_ID, shownAmount: 27000, displayPrice: "₩27,000", agreements: { terms: true, autoRenew: true, refund: true } });
    expect(start.status).toBe(200);
    const consent = h.store.consents().find((c) => c.id === start.body.consentId);
    expect(consent).toMatchObject({ ip: null, userAgent: null });
    expect(h.consent.events.map((e) => [e.consentType, e.subjectUserId, e.idempotencyKey, e.scope])).toEqual([
      ["paid_subscription", A, `paid:${String(start.body.consentId)}`, { subscriptionConsentId: start.body.consentId, shownAmount: 27000, interval: "month", provider: "apple" }],
    ]);
  });

  it("purchase-start: 다른 productId 400, 동의 누락 400", async () => {
    await declare("tok-a");
    const wrong = await request(h.app)
      .post("/api/billing/apple/purchase-start")
      .set(auth("tok-a"))
      .send({ productId: "other", shownAmount: 27000, displayPrice: "₩27,000", agreements: { terms: true, autoRenew: true, refund: true } });
    expect(wrong.status).toBe(400);
    const missing = await request(h.app)
      .post("/api/billing/apple/purchase-start")
      .set(auth("tok-a"))
      .send({ productId: TEST_PRODUCT_ID, shownAmount: 27000, displayPrice: "₩27,000", agreements: { terms: true, autoRenew: false, refund: true } });
    expect(missing.status).toBe(400);
  });

  it("DB 스위치 닫힘 403 apple_iap_disabled(L1 :837), 상품 id 없음 403, 약관 전 403 billing_unavailable", async () => {
    await declare("tok-a");
    h.store.setAppleIapEnabled(false);
    expect((await eligibility()).body.error.code).toBe("apple_iap_disabled");
    h.store.setAppleIapEnabled(true);
    h.store.setAppleProductId(null);
    expect((await eligibility()).body.error.code).toBe("apple_iap_disabled");
    h.store.setAppleProductId(TEST_PRODUCT_ID);
    h.store.setCheckoutSettings({ checkoutOpensAt: kst("2027-03-01T00:00"), paidTermsVersion: "terms-v1.2", refundPolicyVersion: "refund-v1", refundNotice: "n", refundPolicyUrl: null });
    const closed = await eligibility();
    expect(closed.status).toBe(403);
    expect(closed.body.error.code).toBe("billing_unavailable");
  });

  it("DA-1: Sandbox 허용 목록 사용자는 DB 스위치·약관 시행일을 건너뛴다", async () => {
    await declare("tok-a");
    h.store.setAppleIapEnabled(false);
    h.store.setCheckoutSettings({ checkoutOpensAt: kst("2027-03-01T00:00"), paidTermsVersion: "terms-v1.2", refundPolicyVersion: "refund-v1", refundNotice: "n", refundPolicyUrl: null });
    h.apple.allowSandbox(A);
    expect((await eligibility()).status).toBe(200);
    expect((await eligibility("tok-b")).body.error.code).toBe("apple_iap_disabled");
  });

  it("연령 미신고 409, 미성년 무동의 403, 동의 승인 뒤 200(guardian approved)", async () => {
    expect((await eligibility()).body.error.code).toBe("age_declaration_required");
    await declare("tok-minor", "minor_under_19");
    const res = await eligibility("tok-minor");
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("guardian_consent_required");
    await approveGuardian("tok-minor");
    const ok = await eligibility("tok-minor");
    expect(ok.status).toBe(200);
    expect(ok.body.guardian).toEqual({ status: "approved" });
  });

  it("결제사 충돌: 토스 active 409 subscription_exists_other_provider, 토스 incomplete+진행 중 주문 409 conflict, Apple 진행 중 409 already_subscribed", async () => {
    await declare("tok-a");
    await declare("tok-b");
    h.store.addSubscription({ userId: A, provider: "toss", status: "active", billingAnchorDay: 15, currentPeriodEnd: kst("2027-02-15T00:00") });
    expect((await eligibility()).body.error.code).toBe("subscription_exists_other_provider");
    const incomplete = h.store.addSubscription({ userId: B, provider: "toss", status: "incomplete" });
    await h.store.repo.createOrder({ orderId: "ord-b-1", userId: B, subscriptionId: incomplete.id, kind: "initial", periodStart: NOW, periodEnd: kst("2027-02-15T00:00"), amount: 27000, orderName: "Basic" });
    expect((await eligibility("tok-b")).body.error.code).toBe("conflict");
    h.store.patchOrder(h.store.orders()[0]?.id ?? "", { status: "failed" });
    expect((await eligibility("tok-b")).status).toBe(200);
    await buy("tok-b");
    expect((await eligibility("tok-b")).body.error.code).toBe("already_subscribed");
  });
});

describe("POST /api/billing/apple/transactions — 반영·멱등·검증(§4.3)", () => {
  it("첫 구매 → active, Basic 권한, 거래 1행·구독 1행. 같은 거래를 다시 보내도 행 수·응답 동일", async () => {
    await declare("tok-a");
    const { res, signedTransaction, otid } = await buy();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ outcome: "active", basicActive: true, finish: true, notice: null });
    expect(res.body.currentPeriodEnd).toBe(new Date(NOW.getTime() + 31 * DAY).toISOString());
    expect((await status()).body).toMatchObject({ entitlement: "basic_active", canUseAi: true, subscription: { provider: "apple", status: "active" } });
    const again = await postTx("tok-a", signedTransaction);
    expect(again.body).toEqual(res.body);
    expect(h.store.subscriptions().filter((s) => s.provider === "apple")).toHaveLength(1);
    expect(h.store.appleTransactions()).toHaveLength(1);
    expect(h.store.appleTransactions()[0]).toMatchObject({ price: 27000, currency: "KRW", status: "paid", userId: A, entitlementNote: null });
    expect(h.store.appleBindings()).toEqual([expect.objectContaining({ originalTransactionId: otid, userId: A, boundVia: "transaction" })]);
    // 연령 신고 없이도 거래는 반영된다(Apple이 이미 청구). 구매 자격 확인만 연령을 본다.
  });

  it.each([
    ["위조 체인(rogue)", "signature"],
    ["다른 bundleId", "bundle"],
    ["다른 상품", "product"],
    ["구독이 아닌 유형", "type"],
  ])("%s → 400 apple_transaction_invalid(%s), DB 쓰기 0, 권한 없음", async (label, reason) => {
    const p = h.apple.world.purchase({ appAccountToken: await customerKey(A), environment: "Production", purchaseDate: NOW, expiresDate: new Date(NOW.getTime() + 31 * DAY) });
    const jws =
      label === "위조 체인(rogue)"
        ? h.apple.world.signedTransaction(p.transactionId, {}, SIGNERS.rogue)
        : label === "다른 bundleId"
          ? h.apple.world.signedTransaction(p.transactionId, { bundleId: "com.other" })
          : label === "다른 상품"
            ? h.apple.world.signedTransaction(p.transactionId, { productId: "other.product" })
            : h.apple.world.signedTransaction(p.transactionId, { type: "Non-Consumable" });
    const res = await postTx("tok-a", jws);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: "apple_transaction_invalid", details: { reason } });
    expect(h.store.appleTransactions()).toHaveLength(0);
    expect(h.store.appleBindings()).toHaveLength(0);
    expect(h.store.subscriptions()).toHaveLength(0);
    expect((await status()).body.canUseAi).toBe(false);
  });

  it("Production만 받는 설정이면 Sandbox 거래 400(environment)", async () => {
    setup({ apple: { acceptedEnvironments: "Production" } });
    const p = h.apple.world.purchase({ appAccountToken: await customerKey(A), environment: "Sandbox", purchaseDate: NOW, expiresDate: new Date(NOW.getTime() + 31 * DAY) });
    const res = await postTx("tok-a", p.signedTransaction);
    expect(res.body.error).toMatchObject({ code: "apple_transaction_invalid", details: { reason: "environment" } });
  });

  it("Xcode 환경 거래(서명 검증이 생략되는 환경) 400", async () => {
    const forged = signJws(
      transactionPayload({ transactionId: "9", originalTransactionId: "9", environment: "Xcode", purchaseDate: NOW, expiresDate: NOW, signedDate: NOW, appAccountToken: await customerKey(A) }),
    );
    expect((await postTx("tok-a", forged)).body.error.details.reason).toBe("environment");
  });

  it("appAccountToken이 다른 사용자 → 409, Basic 0, 행 0", async () => {
    const p = h.apple.world.purchase({ appAccountToken: await customerKey(B), environment: "Production", purchaseDate: NOW, expiresDate: new Date(NOW.getTime() + 31 * DAY) });
    const res = await postTx("tok-a", p.signedTransaction);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("apple_transaction_owned_by_other_user");
    expect(h.store.subscriptions()).toHaveLength(0);
    expect(alerts("apple_owned_by_other_user")).toBe(1);
  });

  it("DA-2: appAccountToken 없음 + 연결 없음 → 409. 이미 나에게 연결된 otid면 통과", async () => {
    const { otid } = await buy();
    const renewalTx = h.apple.world.renew(otid, { purchaseDate: new Date(NOW.getTime() + 31 * DAY), expiresDate: new Date(NOW.getTime() + 59 * DAY) });
    const tokenless = h.apple.world.signedTransaction(renewalTx, { appAccountToken: undefined });
    expect((await postTx("tok-a", tokenless)).status).toBe(200);
    expect((await postTx("tok-b", tokenless)).body.error.code).toBe("apple_transaction_owned_by_other_user");
    const fresh = h.apple.world.purchase({ appAccountToken: null, environment: "Production", purchaseDate: NOW, expiresDate: new Date(NOW.getTime() + 31 * DAY) });
    expect((await postTx("tok-b", fresh.signedTransaction)).status).toBe(409);
  });

  it("A가 연결한 otid를 B가(자기 token이 박힌 위조는 불가하므로) 같은 거래로 복원 → 409, A 권한 유지", async () => {
    const { otid, signedTransaction } = await buy();
    const res = await postTx("tok-b", signedTransaction);
    expect(res.status).toBe(409);
    expect((await status()).body.canUseAi).toBe(true);
    expect((await status("tok-b")).body.canUseAi).toBe(false);
    // 계정 삭제(연결 user null) 뒤 다른 계정이 token 없는 거래로 복원해도 409(RPC owned_by_other_user)
    h.store.patchAppleBinding(otid, { userId: null });
    const tokenless = h.apple.world.signedTransaction(otid, { appAccountToken: undefined });
    expect((await postTx("tok-b", tokenless)).status).toBe(409);
  });

  it("A 연결 otid에 B의 customer_key가 박힌 거래가 와도(RPC 단계) 409 — binding이 우선", async () => {
    const { otid } = await buy();
    const forB = h.apple.world.signedTransaction(otid, { appAccountToken: await customerKey(B) });
    const res = await postTx("tok-b", forB);
    expect(res.status).toBe(409);
    expect(appleSub(B)).toBeUndefined();
    expect(h.store.appleTransactions().every((t) => t.userId === A)).toBe(true);
  });

  it("Apple API 5xx·429·네트워크 → 502 billing_provider_error(앱은 finish하지 않음), 행 0. 404 → 400", async () => {
    for (const failure of [500, 429, null]) {
      const p = h.apple.world.purchase({ appAccountToken: await customerKey(A), environment: "Production", purchaseDate: NOW, expiresDate: new Date(NOW.getTime() + 31 * DAY) });
      h.apple.world.failNext(failure);
      const res = await postTx("tok-a", p.signedTransaction);
      expect(res.status).toBe(502);
      expect(res.body.error.code).toBe("billing_provider_error");
    }
    expect(h.store.subscriptions()).toHaveLength(0);
    const p = h.apple.world.purchase({ appAccountToken: await customerKey(A), environment: "Production", purchaseDate: NOW, expiresDate: new Date(NOW.getTime() + 31 * DAY) });
    h.apple.world.failNext(404);
    expect((await postTx("tok-a", p.signedTransaction)).body.error).toMatchObject({ code: "apple_transaction_invalid", details: { reason: "not_found" } });
    h.apple.world.failNext(401);
    await postTx("tok-a", p.signedTransaction);
    // 결제 3-2 §5(QA 후속): 상태 코드(500·429·network·401)가 다르면 다른 키라 각각 나간다 — 서로 다른 장애를 합치지 않는다.
    expect(alerts("apple_api_error")).toBeGreaterThanOrEqual(4);
  });

  it("Apple 응답 JWS가 위조(rogue)면 재조회 단계에서 400 — 응답도 다시 검증한다", async () => {
    const p = h.apple.world.purchase({ appAccountToken: await customerKey(A), environment: "Production", purchaseDate: NOW, expiresDate: new Date(NOW.getTime() + 31 * DAY) });
    h.apple.world.useResponseSigner(SIGNERS.rogue);
    const res = await postTx("tok-a", p.signedTransaction);
    expect(res.status).toBe(400);
    expect(h.store.subscriptions()).toHaveLength(0);
  });
});

describe("Sandbox 허용 목록(Q26)", () => {
  it("허용 목록 밖 Sandbox 거래: 저장만, 권한 없음, sandbox_not_allowed + 알림. 허용 목록에 넣고 다시 보내면 active", async () => {
    const { res, signedTransaction } = await buy("tok-a", { environment: "Sandbox" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ outcome: "sandbox_not_allowed", basicActive: false, finish: true, currentPeriodEnd: null });
    expect(res.body.notice).toContain("테스트 환경");
    expect(h.store.appleTransactions()[0]).toMatchObject({ entitlementNote: "sandbox_not_allowed", subscriptionId: null });
    expect(appleSub()).toBeUndefined();
    expect(alerts("apple_sandbox_not_allowed")).toBe(1);
    h.apple.allowSandbox(A);
    const again = await postTx("tok-a", signedTransaction);
    expect(again.body).toMatchObject({ outcome: "active", basicActive: true });
    expect(h.store.appleTransactions()[0]).toMatchObject({ entitlementNote: null });
  });
});

describe("결제사 충돌(L1 :502·:835, DA-3·DA-4)", () => {
  it("토스 active 중 Apple 거래 → 거래 저장·subscription_id null·알림·권한 1개. 토스가 끝나면 일일 대사가 Apple 행을 만든다", async () => {
    h.store.addSubscription({ userId: A, provider: "toss", status: "active", billingAnchorDay: 15, currentPeriodStart: NOW, currentPeriodEnd: kst("2027-01-20T00:00") });
    const { res } = await buy();
    expect(res.body).toMatchObject({ outcome: "other_provider_conflict", basicActive: true });
    expect(res.body.notice).toContain("환불");
    expect(h.store.appleTransactions()[0]).toMatchObject({ subscriptionId: null, entitlementNote: "other_provider_conflict" });
    expect(h.store.subscriptions().filter((s) => ["active", "cancel_scheduled", "past_due", "incomplete"].includes(s.status))).toHaveLength(1);
    expect(alerts("apple_other_provider_conflict")).toBe(1);
    // 토스 기간 종료 → 만료 스윕 → 다음 날 04시 이후 일일 대사가 binding만 있는 otid를 다시 반영
    h.setNow(kst("2027-01-21T05:00"));
    const t = await tick();
    expect(t.body.expired).toBe(1);
    expect(t.body.apple.daily).toMatchObject({ synced: 1 });
    expect(appleSub()).toMatchObject({ status: "active" });
    expect(h.store.appleTransactions()[0]).toMatchObject({ entitlementNote: null });
  });

  it("DA-3: 토스 incomplete(진행 중 주문 0) → 토스 expired + Apple active. 진행 중 주문이 있으면 충돌", async () => {
    h.store.addSubscription({ userId: A, provider: "toss", status: "incomplete" });
    expect((await buy()).res.body.outcome).toBe("active");
    expect(h.store.subscriptions().find((s) => s.provider === "toss")?.status).toBe("expired");
    const inc = h.store.addSubscription({ userId: B, provider: "toss", status: "incomplete" });
    await h.store.repo.createOrder({ orderId: "ord-b-2", userId: B, subscriptionId: inc.id, kind: "initial", periodStart: NOW, periodEnd: kst("2027-02-15T00:00"), amount: 27000, orderName: "Basic" });
    expect((await buy("tok-b")).res.body.outcome).toBe("other_provider_conflict");
  });

  it("DA-4: 같은 사용자의 두 번째 Apple ID 구독 → other_apple_subscription, 거래만 저장 + 알림", async () => {
    await buy();
    const second = await buy();
    expect(second.res.body).toMatchObject({ outcome: "other_apple_subscription", basicActive: true });
    expect(alerts("apple_other_apple_subscription")).toBe(1);
    expect(h.store.subscriptions().filter((s) => s.provider === "apple")).toHaveLength(1);
  });

  it("Apple 구독자의 토스 start·retry → 409 subscription_exists_other_provider(L1 :835)", async () => {
    await declare("tok-a");
    await buy();
    const start = await request(h.app)
      .post("/api/billing/checkout/start")
      .set(auth("tok-a"))
      .send({ planId: "basic_monthly", agreeRecurring: true, agreeTermsRefund: true, shownNextBillingDate: "2027-02-15" });
    expect(start.body.error.code).toBe("subscription_exists_other_provider");
    h.apple.world.billingRetry(appleSub()?.appleOriginalTransactionId ?? "");
    await send("DID_FAIL_TO_RENEW", appleSub()?.appleOriginalTransactionId ?? "");
    expect(appleSub()?.status).toBe("past_due");
    const retry = await request(h.app).post("/api/billing/retry").set(auth("tok-a")).send({ agreeRecurring: true, agreeTermsRefund: true });
    expect(retry.status).toBe(409);
    expect(retry.body.error.code).toBe("subscription_exists_other_provider");
  });
});

describe("App Store Server Notifications V2(§4.4, L1 §6A.4 표)", () => {
  async function subscribed() {
    const { otid } = await buy();
    return otid;
  }

  it("서명 실패·형식 오류 → 400, 저장하지 않음, 상태 불변", async () => {
    const otid = await subscribed();
    h.apple.world.expire(otid);
    const forged = h.apple.world.notification("EXPIRED", otid, { signer: SIGNERS.rogue });
    const res = await notify(forged.signedPayload);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("apple_transaction_invalid");
    expect(h.store.appleNotifications()).toHaveLength(0);
    expect(appleSub()?.status).toBe("active");
    expect((await notify("x".repeat(70 * 1024))).status).toBe(400);
  });

  it("TEST → ignored, 같은 UUID 두 번(웹훅 2회) → 1회만 반영", async () => {
    const t = h.apple.world.notification("TEST", null);
    expect((await notify(t.signedPayload)).status).toBe(200);
    expect(h.store.appleNotifications()[0]).toMatchObject({ status: "ignored", outcome: "test" });
    const otid = await subscribed();
    h.apple.world.renew(otid, { purchaseDate: new Date(NOW.getTime() + 31 * DAY), expiresDate: new Date(NOW.getTime() + 59 * DAY) });
    const n = h.apple.world.notification("DID_RENEW", otid);
    const before = h.apple.world.calls.length;
    expect((await notify(n.signedPayload)).status).toBe(200);
    const afterFirst = h.apple.world.calls.length;
    expect((await notify(n.signedPayload)).status).toBe(200);
    expect(h.apple.world.calls.length).toBe(afterFirst);
    expect(afterFirst).toBeGreaterThan(before);
    expect(h.store.appleNotifications().filter((x) => x.notificationUUID === n.uuid)).toHaveLength(1);
    expect(appleSub()?.currentPeriodEnd).toEqual(new Date(NOW.getTime() + 59 * DAY));
    expect(h.store.appleTransactions()).toHaveLength(2);
  });

  it("상태 매트릭스: 자동 갱신 끔·켬, 결제 실패(retry)·유예·만료", async () => {
    const otid = await subscribed();
    const end = new Date(NOW.getTime() + 31 * DAY);
    h.apple.world.setAutoRenew(otid, 0);
    await send("DID_CHANGE_RENEWAL_STATUS", otid, { subtype: "AUTO_RENEW_DISABLED" });
    expect(appleSub()).toMatchObject({ status: "cancel_scheduled", cancelSource: "app_store", currentPeriodEnd: end });
    expect(appleSub()?.cancelRequestedAt).not.toBeNull();
    h.apple.world.setAutoRenew(otid, 1);
    await send("DID_CHANGE_RENEWAL_STATUS", otid, { subtype: "AUTO_RENEW_ENABLED" });
    expect(appleSub()).toMatchObject({ status: "active", cancelSource: null, cancelRequestedAt: null });

    // 결제 실패(유예 켜졌다고 가정, Q27): 유예 중 권한 유지 → 유예 끝나면 402(canUseAi false)
    h.setNow(new Date(end.getTime() + 60_000));
    const graceEnd = new Date(end.getTime() + 6 * DAY);
    h.apple.world.grace(otid, graceEnd);
    await send("DID_FAIL_TO_RENEW", otid, { subtype: "GRACE_PERIOD" });
    expect(appleSub()).toMatchObject({ status: "past_due", currentPeriodEnd: graceEnd });
    expect((await status()).body.canUseAi).toBe(true);
    h.setNow(new Date(graceEnd.getTime() + 60_000));
    h.apple.world.billingRetry(otid);
    await send("GRACE_PERIOD_EXPIRED", otid);
    expect(appleSub()).toMatchObject({ status: "past_due", currentPeriodEnd: end });
    expect((await status()).body.canUseAi).toBe(false);
    // Billing Retry는 진행 중 구독으로 남아 토스 신청을 막는다
    const preview = await request(h.app).get("/api/billing/checkout-preview").set(auth("tok-a"));
    expect(preview.body).toMatchObject({ blocker: "other_provider", otherProvider: { provider: "apple", status: "past_due" } });
    h.apple.world.expire(otid);
    await send("EXPIRED", otid, { subtype: "BILLING_RETRY" });
    expect(appleSub()?.status).toBe("expired");
  });

  it("REFUND(현재 기간) → refunded·즉시 권한 없음, REFUND_REVERSED → 다시 active·거래 paid", async () => {
    const otid = await subscribed();
    h.setNow(new Date(NOW.getTime() + DAY));
    h.apple.world.refund(otid, h.now());
    await send("REFUND", otid);
    expect(appleSub()).toMatchObject({ status: "refunded", currentPeriodEnd: h.now() });
    expect(h.store.appleTransactions()[0]?.status).toBe("refunded");
    expect((await status()).body.canUseAi).toBe(false);
    h.setNow(new Date(NOW.getTime() + 2 * DAY));
    h.apple.world.reverseRefund(otid);
    await send("REFUND_REVERSED", otid);
    expect(appleSub()).toMatchObject({ status: "active", refundedAt: null });
    expect(h.store.appleTransactions()[0]?.status).toBe("paid");
    expect((await status()).body.canUseAi).toBe(true);
  });

  it("DA-6: 과거 갱신 거래 하나만 환불 → 구독은 active 유지, 그 거래만 refunded(결제내역 '환불')", async () => {
    const otid = await subscribed();
    h.setNow(new Date(NOW.getTime() + 31 * DAY));
    h.apple.world.renew(otid, { purchaseDate: h.now(), expiresDate: new Date(h.now().getTime() + 28 * DAY) });
    await send("DID_RENEW", otid);
    h.setNow(new Date(h.now().getTime() + DAY));
    h.apple.world.refund(otid, h.now());
    await send("REFUND", otid, { transactionId: otid });
    expect(appleSub()?.status).toBe("active");
    expect(h.store.appleTransactions().find((t) => t.transactionId === otid)?.status).toBe("refunded");
    const payments = await request(h.app).get("/api/billing/payments").set(auth("tok-a"));
    expect((payments.body as PaymentHistoryResponse).items.map((i) => i.statusLabel)).toEqual(["완료", "환불"]);
  });

  it("REVOKE(가족 공유 철회) → expired + apple_revoke 알림", async () => {
    const otid = await subscribed();
    h.setNow(new Date(NOW.getTime() + DAY));
    h.apple.world.revokeFamily(otid, h.now());
    await send("REVOKE", otid);
    expect(appleSub()?.status).toBe("expired");
    expect(alerts("apple_revoke")).toBe(1);
  });

  it("알림과 재조회 결과가 다르면 재조회를 따르고 apple_state_mismatch 알림", async () => {
    const otid = await subscribed();
    await send("DID_CHANGE_RENEWAL_STATUS", otid, { subtype: "AUTO_RENEW_DISABLED" });
    expect(appleSub()?.status).toBe("active");
    expect(alerts("apple_state_mismatch")).toBe(1);
  });

  it("거래 POST 없이 알림이 먼저 오면 appAccountToken으로 사용자를 찾아 연결(bound_via notification). 모르는 token이면 ignored + unbound 알림", async () => {
    const p = h.apple.world.purchase({ appAccountToken: await customerKey(A), environment: "Production", purchaseDate: NOW, expiresDate: new Date(NOW.getTime() + 31 * DAY) });
    await send("SUBSCRIBED", p.otid, { subtype: "INITIAL_BUY" });
    expect(appleSub()?.status).toBe("active");
    expect(h.store.appleBindings()[0]?.boundVia).toBe("notification");
    const stranger = h.apple.world.purchase({ appAccountToken: "99999999-9999-4999-8999-999999999999", environment: "Production", purchaseDate: NOW, expiresDate: new Date(NOW.getTime() + 31 * DAY) });
    await send("SUBSCRIBED", stranger.otid, { subtype: "INITIAL_BUY" });
    expect(h.store.appleNotifications().at(-1)).toMatchObject({ status: "ignored", outcome: "unbound" });
    expect(alerts("apple_unbound_notification")).toBe(1);
  });

  it("순서 역전: DID_RENEW가 SUBSCRIBED보다 먼저 와도 최종 상태 같음. 늦게 도착한 이른 스냅샷은 stale로 무시", async () => {
    const p = h.apple.world.purchase({ appAccountToken: await customerKey(A), environment: "Production", purchaseDate: NOW, expiresDate: new Date(NOW.getTime() + 31 * DAY) });
    h.setNow(new Date(NOW.getTime() + 31 * DAY));
    h.apple.world.renew(p.otid, { purchaseDate: h.now(), expiresDate: new Date(h.now().getTime() + 28 * DAY) });
    const renew = h.apple.world.notification("DID_RENEW", p.otid);
    const sub = h.apple.world.notification("SUBSCRIBED", p.otid, { subtype: "INITIAL_BUY", transactionId: p.otid });
    await notify(renew.signedPayload);
    await notify(sub.signedPayload);
    expect(appleSub()).toMatchObject({ status: "active", currentPeriodEnd: new Date(h.now().getTime() + 28 * DAY) });
    // 시계를 되돌려(이른 서명) 만료 스냅샷을 반영하려 해도 stale
    const latestSigned = appleSub()?.appleSyncedSignedAt;
    h.setNow(new Date(NOW.getTime() + DAY));
    h.apple.world.expire(p.otid);
    await send("EXPIRED", p.otid);
    expect(appleSub()?.status).toBe("active");
    expect(appleSub()?.appleSyncedSignedAt).toEqual(latestSigned);
  });

  it("미성년: 동의 없이 기기 설정 재구독 → 권한 + attention + 알림(L1 :503). 동의 철회 뒤 DID_RENEW → 알림. PRICE_INCREASE → 알림", async () => {
    await declare("tok-minor", "minor_under_19");
    const { res, otid } = await buy("tok-minor");
    expect(res.body).toMatchObject({ outcome: "active", basicActive: true });
    expect(appleSub(MINOR)?.attention).toBe("minor_without_guardian");
    expect(alerts("apple_minor_without_guardian")).toBe(1);
    // 9A/웹 미리보기: 보호자 단계 blocker가 other_provider보다 먼저(DA7-5), Apple 구독자도 동의 요청 가능
    const preview = await request(h.app).get("/api/billing/checkout-preview").set(auth("tok-minor"));
    expect(preview.body).toMatchObject({ blocker: "guardian_consent_required", otherProvider: { provider: "apple", status: "active" } });
    await approveGuardian("tok-minor");
    const afterApprove = await request(h.app).get("/api/billing/checkout-preview").set(auth("tok-minor"));
    expect(afterApprove.body.blocker).toBe("other_provider");
    const view = await request(h.app).get("/api/billing/subscription").set(auth("tok-minor"));
    expect(view.body.guardian).toMatchObject({ status: "approved" });
    // 다음 반영에서 동의가 확인되면 attention을 지운다
    h.apple.world.renew(otid, { purchaseDate: new Date(NOW.getTime() + 31 * DAY), expiresDate: new Date(NOW.getTime() + 59 * DAY) });
    await send("DID_RENEW", otid);
    expect(appleSub(MINOR)?.attention).toBeNull();
    // 철회 뒤 DID_RENEW
    const revokeToken = h.notifier.lastRevokeToken();
    expect((await request(h.app).post(`/api/guardian-consents/${revokeToken}/revoke`).send({})).status).toBe(200);
    h.apple.world.renew(otid, { purchaseDate: new Date(NOW.getTime() + 59 * DAY), expiresDate: new Date(NOW.getTime() + 90 * DAY) });
    await send("DID_RENEW", otid);
    expect(alerts("apple_renewed_after_guardian_revoke")).toBe(1);
    await send("PRICE_INCREASE", otid, { subtype: "PENDING" });
    expect(alerts("apple_price_increase")).toBe(1);
  });
});

describe("알림 처리 신뢰성 — 주입 실패 뒤 잠금 해제·재처리(§5.2, QA 레시피)", () => {
  it("처리 중 저장소 예외 → 200 + failed(재시도 시각 기록) → 다음 tick(backoff 뒤)에 processed", async () => {
    const { otid } = await buy();
    h.apple.world.expire(otid);
    h.store.inject("applySnapshot");
    const n = h.apple.world.notification("EXPIRED", otid);
    expect((await notify(n.signedPayload)).status).toBe(200);
    const row = h.store.appleNotifications().find((x) => x.notificationUUID === n.uuid);
    expect(row).toMatchObject({ status: "failed", attempts: 1, lockedUntil: null });
    expect(row?.nextAttemptAt?.getTime()).toBe(NOW.getTime() + 10 * 60 * 1000);
    expect(appleSub()?.status).toBe("active");
    h.setNow(new Date(NOW.getTime() + 11 * 60 * 1000));
    const t = await tick();
    expect(t.body.apple.notifications).toMatchObject({ processed: 1 });
    expect(h.store.appleNotifications().find((x) => x.notificationUUID === n.uuid)?.status).toBe("processed");
    expect(appleSub()?.status).toBe("expired");
  });

  it("finish 자체가 실패해도 잠금 TTL(120초)이 지나면 tick이 다시 잡는다(영구 processing 없음)", async () => {
    const { otid } = await buy();
    h.apple.world.expire(otid);
    h.store.inject("finishNotification");
    const n = h.apple.world.notification("EXPIRED", otid);
    expect((await notify(n.signedPayload)).status).toBe(200);
    // 성공 finish가 실패 → catch의 failed finish가 잠금을 풀고 재시도 시각을 남긴다
    const row = h.store.appleNotifications().find((x) => x.notificationUUID === n.uuid);
    expect(row).toMatchObject({ status: "failed", lockedUntil: null });
    // 프로세스가 처리 도중 죽은 경우(잠금만 남음): TTL 전 tick은 건드리지 않고, TTL이 지나면 다시 잡는다
    h.setNow(new Date(NOW.getTime() + 11 * 60 * 1000));
    h.store.patchAppleNotification(row?.id ?? "", { status: "processing", lockedUntil: new Date(h.now().getTime() + 60_000) });
    await tick();
    expect(h.store.appleNotifications().find((x) => x.notificationUUID === n.uuid)?.status).toBe("processing");
    h.setNow(new Date(h.now().getTime() + 121_000));
    await tick();
    expect(h.store.appleNotifications().find((x) => x.notificationUUID === n.uuid)).toMatchObject({ status: "processed", lockedUntil: null });
    expect(appleSub()?.status).toBe("expired");
  });

  it("Apple API 429는 시도 횟수를 늘리지 않고, 계속 실패하면 8회 뒤 failed 고정 + apple_notification_failed", async () => {
    const { otid } = await buy();
    h.apple.world.failNext(429);
    const n = h.apple.world.notification("DID_RENEW", otid);
    await notify(n.signedPayload);
    expect(h.store.appleNotifications().find((x) => x.notificationUUID === n.uuid)).toMatchObject({ status: "failed", attempts: 0 });
    const id = h.store.appleNotifications().find((x) => x.notificationUUID === n.uuid)?.id ?? "";
    for (let i = 0; i < NOTIFICATION_MAX_ATTEMPTS + 2; i += 1) {
      h.apple.world.failNext(500);
      h.store.patchAppleNotification(id, { nextAttemptAt: null });
      await h.deps.apple.notifications.processById(id);
    }
    expect(h.store.appleNotifications().find((x) => x.id === id)).toMatchObject({ status: "failed", attempts: NOTIFICATION_MAX_ATTEMPTS, nextAttemptAt: null });
    expect(alerts("apple_notification_failed")).toBe(1);
  });

  it("동시 2요청(같은 알림 웹훅 2회 + 같은 거래 POST) → 구독 1행, 거래 중복 0, claim 1회", async () => {
    const p = h.apple.world.purchase({ appAccountToken: await customerKey(A), environment: "Production", purchaseDate: NOW, expiresDate: new Date(NOW.getTime() + 31 * DAY) });
    const n = h.apple.world.notification("SUBSCRIBED", p.otid, { subtype: "INITIAL_BUY" });
    const results = await Promise.all([notify(n.signedPayload), notify(n.signedPayload), postTx("tok-a", p.signedTransaction), postTx("tok-a", p.signedTransaction)]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(h.store.subscriptions().filter((s) => s.provider === "apple")).toHaveLength(1);
    expect(h.store.appleTransactions()).toHaveLength(1);
    expect(h.store.appleNotifications()).toHaveLength(1);
    expect(h.store.appleNotifications()[0]?.attempts).toBe(1);
  });

  it("토스 confirm과 Apple sync 동시 → 진행 중 구독 1개(이중 권한 없음)", async () => {
    await declare("tok-a");
    const start = await request(h.app)
      .post("/api/billing/checkout/start")
      .set(auth("tok-a"))
      .send({ planId: "basic_monthly", agreeRecurring: true, agreeTermsRefund: true, shownNextBillingDate: "2027-02-15" });
    const { checkoutId, customerKey: ck } = start.body as { checkoutId: string; customerKey: string };
    const p = h.apple.world.purchase({ appAccountToken: ck, environment: "Production", purchaseDate: NOW, expiresDate: new Date(NOW.getTime() + 31 * DAY) });
    await Promise.all([
      request(h.app).post("/api/billing/checkout/confirm").set(auth("tok-a")).send({ checkoutId, authKey: "auth-key-3A-1", customerKey: ck }),
      postTx("tok-a", p.signedTransaction),
    ]);
    const open = h.store.subscriptions().filter((s) => s.userId === A && ["incomplete", "active", "cancel_scheduled", "past_due"].includes(s.status));
    expect(open).toHaveLength(1);
  });
});

describe("대사·tick(§5)", () => {
  it("알림을 하나도 못 받아도(이력에만 존재) 일일 대사가 채운다. 20시간 안에는 다시 돌지 않는다", async () => {
    const { otid } = await buy();
    h.setNow(new Date(NOW.getTime() + 2 * DAY));
    h.apple.world.expire(otid);
    h.apple.world.notification("EXPIRED", otid); // 이력에만 남고 웹훅은 오지 않음
    h.apple.world.notification("DID_CHANGE_RENEWAL_STATUS", otid, { subtype: "AUTO_RENEW_DISABLED" });
    h.apple.world.setHistoryPageSize(1);
    const t = await tick();
    expect(t.body.apple.daily).toMatchObject({ synced: 1, drift: 1, failed: 0, historyRecorded: 2 });
    expect(appleSub()?.status).toBe("expired");
    expect(h.store.appleNotifications().every((n) => n.source === "history" && n.status === "processed")).toBe(true);
    expect(alerts("apple_reconcile_drift")).toBe(1);
    h.setNow(new Date(h.now().getTime() + 60 * 60 * 1000));
    expect((await tick()).body.apple.daily).toBeNull();
    h.setNow(new Date(h.now().getTime() + 20 * 60 * 60 * 1000));
    expect((await tick()).body.apple.daily).not.toBeNull();
  });

  it("KST 04:00 전에는 일일 대사를 하지 않는다. 일일 대사 실패 → lease 해제·30분 뒤 재시도", async () => {
    h.setNow(kst("2027-01-16T03:00"));
    expect((await tick()).body.apple).toMatchObject({ daily: null });
    h.setNow(kst("2027-01-16T05:00"));
    h.store.inject("listSubscriptionsToReconcile");
    const failed = await tick();
    expect(failed.status).toBe(200);
    expect(failed.body.apple.daily).toBeNull();
    expect(h.store.leases().find((l) => l.name === "billing_apple_daily")).toMatchObject({ holder: null, lockedUntil: null });
    h.setNow(kst("2027-01-16T05:10"));
    expect((await tick()).body.apple.daily).toBeNull();
    h.setNow(kst("2027-01-16T05:40"));
    expect((await tick()).body.apple.daily).not.toBeNull();
  });

  it("Apple 단계 예외는 토스 단계(대사·만료·갱신)에 영향이 없다", async () => {
    h.store.inject("listNotificationsToProcess");
    const t = await tick();
    expect(t.status).toBe(200);
    expect(t.body).toMatchObject({ ran: true, apple: null });
    expect(t.body.reconcile).not.toBeNull();
    expect(t.body.renewals).not.toBeNull();
    expect(alerts("job_failed")).toBe(1);
  });

  it("/internal/billing/apple/reconcile: CRON_SECRET 필요, Apple 단계만 실행", async () => {
    expect((await request(h.app).post("/internal/billing/apple/reconcile")).status).toBe(401);
    const res = await request(h.app).post("/internal/billing/apple/reconcile").set("Authorization", `Bearer ${TEST_CRON_SECRET}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ran: true, reconcile: null, renewals: null, expired: null });
    expect(res.body.apple).not.toBeNull();
  });
});

describe("기존 엔드포인트의 Apple 분기(§4.6)", () => {
  it.each(["active", "cancel_scheduled", "past_due"] as const)("Apple %s: 해지·해지 취소·카드 변경 → 409 managed_by_app_store", async (state) => {
    const { otid } = await buy();
    if (state === "cancel_scheduled") {
      h.apple.world.setAutoRenew(otid, 0);
      await send("DID_CHANGE_RENEWAL_STATUS", otid, { subtype: "AUTO_RENEW_DISABLED" });
    } else if (state === "past_due") {
      h.apple.world.billingRetry(otid);
      await send("DID_FAIL_TO_RENEW", otid);
    }
    expect(appleSub()?.status).toBe(state);
    for (const path of ["/api/billing/cancel", "/api/billing/cancel/undo"]) {
      const res = await request(h.app).post(path).set(auth("tok-a")).send({});
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("managed_by_app_store");
    }
    const card = await request(h.app).post("/api/billing/card/change/start").set(auth("tok-a")).send({});
    expect(card.status).toBe(409);
  });

  it("GET /subscription: active는 다음 갱신일(KST, 서버 계산)·currentPeriodEnd, 해지 예약은 이용 가능 마지막 날, past_due 안내, 만료는 안내·App Store 관리 없음", async () => {
    const { otid } = await buy();
    const end = new Date(NOW.getTime() + 31 * DAY); // 2027-02-15 14:00 KST
    let view = (await request(h.app).get("/api/billing/subscription").set(auth("tok-a"))).body;
    expect(view).toMatchObject({
      provider: "apple",
      status: "active",
      currentPeriodEnd: end.toISOString(),
      nextBillingDate: "2027-02-15",
      usableUntilDate: null,
      card: null,
      actions: { cancel: false, undoCancel: false, changeCard: false, retry: false, manageInAppStore: true },
    });
    expect(view.notice).toContain("App Store");
    h.apple.world.setAutoRenew(otid, 0);
    await send("DID_CHANGE_RENEWAL_STATUS", otid, { subtype: "AUTO_RENEW_DISABLED" });
    view = (await request(h.app).get("/api/billing/subscription").set(auth("tok-a"))).body;
    expect(view).toMatchObject({ status: "cancel_scheduled", nextBillingDate: null, usableUntilDate: "2027-02-15", cancelScheduled: true, canUndoCancel: false });
    h.setNow(new Date(end.getTime() + 60_000));
    h.apple.world.billingRetry(otid);
    await send("DID_FAIL_TO_RENEW", otid);
    view = (await request(h.app).get("/api/billing/subscription").set(auth("tok-a"))).body;
    expect(view).toMatchObject({ status: "past_due", nextBillingDate: null, usableUntilDate: null, notice: "App Store에서 결제 수단을 확인하거나 구독을 해지해 주세요." });
    h.apple.world.expire(otid);
    await send("EXPIRED", otid);
    view = (await request(h.app).get("/api/billing/subscription").set(auth("tok-a"))).body;
    // 자동 갱신을 끈(해지) 뒤 끝난 만료라 사유는 canceled — 안내 없음(3A A6). 결제 실패 만료만 안내가 붙는다(2026-11-29, 아래 테스트).
    expect(view).toMatchObject({ status: "expired", notice: null, noticeCode: null, actions: { manageInAppStore: false } });
  });

  it("GET /subscription: 결제 실패로 끝난 Apple 만료는 402·배너와 같은 Apple 결제 실패 문구와 noticeCode apple_payment_failed(2026-11-29 오너 결정)", async () => {
    const { otid } = await buy();
    const end = new Date(NOW.getTime() + 31 * DAY);
    h.setNow(new Date(end.getTime() + 60_000));
    h.apple.world.billingRetry(otid);
    await send("DID_FAIL_TO_RENEW", otid);
    h.apple.world.expire(otid);
    // 결제 재시도 끝에 만료(자동 갱신은 켜진 채) — `decideExpiredReason`이 payment_failed로 판정하는 Apple 조건(fake의 expire는 자동 갱신을 끈다).
    h.apple.world.setAutoRenew(otid, 1);
    await send("EXPIRED", otid);
    const view = (await request(h.app).get("/api/billing/subscription").set(auth("tok-a"))).body;
    expect(view).toMatchObject({
      provider: "apple",
      status: "expired",
      notice: APPLE_PAYMENT_FAILED_MESSAGE,
      noticeCode: "apple_payment_failed",
      actions: { manageInAppStore: false },
    });
  });

  it("GET /subscription: 환불로 끝난 Apple 구독은 안내·noticeCode 없음(3A A6 유지)", async () => {
    const { otid } = await buy();
    h.setNow(new Date(NOW.getTime() + DAY));
    h.apple.world.refund(otid, h.now());
    await send("REFUND", otid);
    const view = (await request(h.app).get("/api/billing/subscription").set(auth("tok-a"))).body;
    expect(view).toMatchObject({ provider: "apple", status: "refunded", notice: null, noticeCode: null });
  });

  it("자동 갱신 끔(autoRenew false)인 active는 다음 갱신일이 없다", async () => {
    await buy("tok-a", { autoRenew: 1 });
    const sub = appleSub();
    h.store.patchSubscription(sub?.id ?? "", { appleAutoRenew: false });
    expect((await request(h.app).get("/api/billing/subscription").set(auth("tok-a"))).body.nextBillingDate).toBeNull();
  });

  it("GET /payments: 토스 주문과 Apple 거래를 시각순으로 병합, 같은 커서로 이어 읽기, '완료' 라벨·Apple 안내", async () => {
    await declare("tok-a");
    const start = await request(h.app)
      .post("/api/billing/checkout/start")
      .set(auth("tok-a"))
      .send({ planId: "basic_monthly", agreeRecurring: true, agreeTermsRefund: true, shownNextBillingDate: "2027-02-15" });
    await request(h.app).post("/api/billing/checkout/confirm").set(auth("tok-a")).send({ checkoutId: start.body.checkoutId, authKey: "auth-key-3A-2", customerKey: start.body.customerKey });
    h.setNow(kst("2027-01-14T10:00"));
    await buy("tok-a"); // 토스 active라 충돌 — 거래는 결제 사실로 보인다
    h.setNow(kst("2027-01-16T10:00"));
    const all = await request(h.app).get("/api/billing/payments").set(auth("tok-a"));
    expect((all.body as PaymentHistoryResponse).items.map((i) => i.provider)).toEqual(["toss", "apple"]);
    const apple = all.body.items[1];
    expect(apple).toMatchObject({ kind: "apple", amount: 27000, status: "paid", statusLabel: "완료", receiptUrl: null, receiptNote: "Apple 구매 내역에서 확인할 수 있어요", paidDate: "2027-01-14" });
    expect(all.body.items[0].statusLabel).toBe("완료");
    const first = await request(h.app).get("/api/billing/payments?limit=1").set(auth("tok-a"));
    expect(first.body.items).toHaveLength(1);
    const second = await request(h.app).get(`/api/billing/payments?limit=1&cursor=${first.body.nextCursor}`).set(auth("tok-a"));
    expect((second.body as PaymentHistoryResponse).items.map((i) => i.provider)).toEqual(["apple"]);
    expect(second.body.nextCursor).toBeNull();
    const view = await request(h.app).get("/api/billing/subscription").set(auth("tok-a"));
    expect(view.body.recentPayments).toHaveLength(1);
  });

  it("관리자 환불은 Apple 거래를 다루지 않는다(payment_orders에 없음 → 404)", async () => {
    await buy();
    const res = await request(h.app)
      .post("/admin/billing/refund")
      .set({ "X-Admin-Token": TEST_ADMIN_TOKEN, ...auth("tok-admin") })
      .send({ orderId: h.store.appleTransactions()[0]?.transactionId, reason: "x", entitlementAction: "none", idempotencyKey: "k-1" });
    expect([400, 404]).toContain(res.status);
    expect(h.store.refunds()).toHaveLength(0);
  });
});

describe("관리자 테스트 알림(§4.5)", () => {
  it("3중 인증 뒤 토큰 발급·상태 조회, 토큰 없으면 401, 허용 목록 밖 403", async () => {
    const body = { environment: "Sandbox" };
    expect((await request(h.app).post("/admin/billing/apple/test-notification").set(auth("tok-admin")).send(body)).status).toBe(401);
    expect((await request(h.app).post("/admin/billing/apple/test-notification").set({ "X-Admin-Token": TEST_ADMIN_TOKEN, ...auth("tok-a") }).send(body)).status).toBe(403);
    const ok = await request(h.app).post("/admin/billing/apple/test-notification").set({ "X-Admin-Token": TEST_ADMIN_TOKEN, ...auth("tok-admin") }).send(body);
    expect(ok.status).toBe(200);
    expect(ok.body.testNotificationToken).toMatch(/^test-token-/);
    const st = await request(h.app)
      .get(`/admin/billing/apple/test-notification/${ok.body.testNotificationToken}?environment=Sandbox`)
      .set({ "X-Admin-Token": TEST_ADMIN_TOKEN, ...auth("tok-admin") });
    expect(st.body.sendAttempts[0]).toMatchObject({ result: "SUCCESS" });
    expect(consoleOutput.some((line) => line.includes("[billing-admin]") && line.includes(String(ok.body.testNotificationToken)))).toBe(false);
  });
});

describe("보안·로그", () => {
  it("로그에 서명 문자열(JWS)·전체 customer_key·키 값이 없다", async () => {
    await declare("tok-a");
    const { otid, signedTransaction } = await buy();
    h.apple.world.expire(otid);
    const n = await send("EXPIRED", otid);
    await notify(h.apple.world.notification("EXPIRED", otid, { signer: SIGNERS.rogue }).signedPayload);
    const p = h.apple.world.purchase({ appAccountToken: await customerKey(B), environment: "Production", purchaseDate: NOW, expiresDate: new Date(NOW.getTime() + 31 * DAY) });
    await postTx("tok-a", p.signedTransaction);
    const joined = consoleOutput.join("\n");
    const ck = await customerKey(A);
    expect(joined).not.toContain(signedTransaction.split(".")[2] ?? "zz");
    expect(joined).not.toContain(n.signedPayload.split(".")[1] ?? "zz");
    expect(joined).not.toContain(ck);
    expect(joined).not.toContain(otid);
    expect(joined).not.toContain("PRIVATE KEY");
  });
});

describe("3A QA 후속 — 알림 실패만 제한·본문 오류 400/413·로그·토큰 형식·소유자 행 보호", () => {
  it("위조·잘못된 본문이 IP별 한도(300)를 넘으면 그 실패만 429, 같은 IP의 정상 Apple 알림은 200", async () => {
    const { otid } = await buy();
    for (let i = 0; i < 299; i += 1) {
      const bad = await request(h.app).post("/api/billing/apple/notifications").send({ wrong: true });
      expect(bad.status).toBe(400);
    }
    const forged = h.apple.world.notification("DID_RENEW", otid, { signer: SIGNERS.rogue });
    expect((await notify(forged.signedPayload)).status).toBe(400); // 300번째 실패
    expect((await notify(forged.signedPayload)).status).toBe(429); // 301번째 실패
    expect((await request(h.app).post("/api/billing/apple/notifications").set("Content-Type", "application/json").send("{bad json")).status).toBe(429);
    const genuine = h.apple.world.notification("DID_RENEW", otid);
    expect((await notify(genuine.signedPayload)).status).toBe(200);
    expect(h.store.appleNotifications().find((n) => n.notificationUUID === genuine.uuid)?.status).toBe("processed");
    // 정상 알림은 세지 않는다 — 한도를 넘긴 뒤에도 계속 200
    expect((await notify(h.apple.world.notification("DID_RENEW", otid).signedPayload)).status).toBe(200);
  });

  it("정상 알림 400건은 제한되지 않는다(성공은 세지 않음)", async () => {
    const t = h.apple.world.notification("TEST", null);
    for (let i = 0; i < 320; i += 1) expect((await notify(t.signedPayload)).status).toBe(200);
  }, 20_000);

  it.each([
    ["Apple 알림", "/api/billing/apple/notifications"],
    ["일반 라우트", "/api/billing/age-declaration"],
  ])("%s: 잘못된 JSON 400 validation_error, 100KB 초과 413 payload_too_large, 본문은 로그에 없다", async (_label, path) => {
    const secret = "SECRET-BODY-MARKER-3a";
    const bad = await request(h.app).post(path).set(auth("tok-a")).set("Content-Type", "application/json").send(`{"x":"${secret}"`);
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ error: { code: "validation_error", message: "요청 형식이 올바르지 않습니다." } });
    const big = await request(h.app)
      .post(path)
      .set(auth("tok-a"))
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ signedPayload: `${secret}${"a".repeat(110 * 1024)}` }));
    expect(big.status).toBe(413);
    expect(big.body).toEqual({ error: { code: "payload_too_large", message: "요청 본문이 너무 큽니다." } });
    const joined = consoleOutput.join("\n");
    expect(joined).not.toContain(secret);
    expect(joined).toContain(`type=entity.parse.failed status=400 route=POST ${path}`);
    expect(joined).toContain(`type=entity.too.large status=413 route=POST ${path}`);
  });

  it.each(["abc%2Fdef", "a.b", "a%25b", "x".repeat(129)])("관리자 테스트 알림 상태: 잘못된 토큰 형식(%s) → 400, Apple 호출 0", async (token) => {
    const res = await request(h.app)
      .get(`/admin/billing/apple/test-notification/${token}?environment=Sandbox`)
      .set({ "X-Admin-Token": TEST_ADMIN_TOKEN, ...auth("tok-admin") });
    expect(res.status).toBe(400);
    expect(h.apple.world.calls.filter((c) => c.method === "getTestNotificationStatus")).toHaveLength(0);
  });

  it("다른 사용자의 같은 거래 반영 시도는 소유자 거래 행(status·expires·raw)을 바꾸지 않는다", async () => {
    const { otid } = await buy();
    const before = h.store.appleTransactions()[0];
    h.setNow(new Date(NOW.getTime() + DAY));
    const result = await h.store.appleRepo.applySnapshot({
      userId: B,
      originalTransactionId: otid,
      environment: "Production",
      productId: TEST_PRODUCT_ID,
      appAccountToken: null,
      boundVia: "transaction",
      snapshot: { status: "expired", periodStart: NOW, periodEnd: NOW, autoRenew: false, statusCode: 2, graceExpiresAt: null, signedAt: h.now(), lastTransactionId: otid },
      transactions: [
        {
          transactionId: otid,
          originalTransactionId: otid,
          productId: TEST_PRODUCT_ID,
          purchaseDate: NOW,
          expiresDate: new Date(NOW.getTime() + 99 * DAY),
          price: 1,
          currency: "KRW",
          revocationDate: h.now(),
          revocationReason: "0",
          appAccountToken: null,
          signedDate: h.now(),
          transactionReason: "PURCHASE",
          webOrderLineItemId: null,
          inAppOwnershipType: "PURCHASED",
          status: "refunded",
          rawPayload: { forged: true },
        },
      ],
      allowEntitlement: true,
      now: h.now(),
    });
    expect(result.outcome).toBe("owned_by_other_user");
    expect(h.store.appleTransactions()[0]).toEqual(before);
    expect(appleSub()?.status).toBe("active");
  });
});
