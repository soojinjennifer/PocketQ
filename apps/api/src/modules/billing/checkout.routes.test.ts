/**
 * 결제 Phase 2 API 통합 테스트(계획 "테스트 — API 통합" ①~⑪·⑬). createApp + 실제 라우터, 메모리 저장소, fakeTossClient, 고정 시계.
 * 실제 토스·Supabase 호출 없음.
 */
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { kst } from "../../test-support/billingFixtures";
import {
  createHarness,
  OPEN_CHECKOUT_SETTINGS,
  TEST_CLIENT_KEY,
  TEST_SECRET_KEY,
  TEST_WEB_ORIGIN,
  type Harness,
} from "../../test-support/billingPhase2Harness";
import { FAKE_BILLING_KEY_PREFIX } from "../../infrastructure/payments/toss/fakeTossClient";

const getUserMock = vi.fn();

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ auth: { getUser: getUserMock } })),
}));

const { evaluateCheckoutConfig } = await import("./checkoutAvailability");
const { sha256Hex } = await import("./tokens");

// 전역 rate limiter(사용자당 분당 30회)에 걸리지 않게 테스트마다 다른 사용자 id를 쓴다(figuresStage5 테스트와 같은 방식).
let userSeq = 0;
let USERS: Record<string, string> = {};
let ADULT = "";
let MINOR = "";
let APPLE = "";

function nextUsers(): void {
  userSeq += 1;
  const n = String(userSeq).padStart(8, "0");
  USERS = {
    "tok-adult": `a${n.slice(1)}-0000-4000-8000-000000000001`,
    "tok-minor": `b${n.slice(1)}-0000-4000-8000-000000000002`,
    "tok-other": `c${n.slice(1)}-0000-4000-8000-000000000003`,
    "tok-apple": `d${n.slice(1)}-0000-4000-8000-000000000004`,
  };
  ADULT = USERS["tok-adult"] ?? "";
  MINOR = USERS["tok-minor"] ?? "";
  APPLE = USERS["tok-apple"] ?? "";
}

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

const START_BODY = { planId: "basic_monthly", agreeRecurring: true, agreeTermsRefund: true, shownNextBillingDate: "2027-02-10" };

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
  h = createHarness();
  // 체험이 끝난 성인 회원(만료), 미신고 상태
  h.store.addUser(ADULT, { trialEndsAt: kst("2026-11-27T10:00"), email: "adult@example.com", nickname: "성인학생" });
  h.store.addUser(MINOR, { trialEndsAt: kst("2026-11-27T10:00"), email: "minor.student@example.com", nickname: "중학생" });
  h.store.addUser(USERS["tok-other"] ?? "", { trialEndsAt: kst("2026-11-27T10:00") });
  h.store.addUser(APPLE, { trialEndsAt: kst("2026-11-27T10:00") });
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function declare(token: string, declaration: "adult_19_plus" | "minor_under_19") {
  return request(h.app).post("/api/billing/age-declaration").set(auth(token)).send({ declaration });
}

async function startCheckout(token = "tok-adult", body: Record<string, unknown> = START_BODY) {
  return request(h.app).post("/api/billing/checkout/start").set(auth(token)).send(body);
}

async function confirm(token: string, checkoutId: string, authKey: string, customerKey: string) {
  return request(h.app).post("/api/billing/checkout/confirm").set(auth(token)).send({ checkoutId, authKey, customerKey });
}

async function adultStarted() {
  await declare("tok-adult", "adult_19_plus");
  const res = await startCheckout();
  expect(res.status).toBe(200);
  return res.body as { checkoutId: string; customerKey: string };
}

describe("① 결제 닫힘", () => {
  it.each([
    ["스위치 off", { enabled: false }],
    ["live 키인데 허용 안 됨", { secretKey: "live_sk_abc123", clientKey: "live_ck_abc123" }],
    ["암호화 키 형식 오류", { encryptionKey: "short" }],
  ])("env %s → 사용자 API 403·preview available false·공개 API 404·status false, 토스 0회", async (_label, override) => {
    h = createHarness({
      config: evaluateCheckoutConfig({
        enabled: true,
        secretKey: TEST_SECRET_KEY,
        clientKey: TEST_CLIENT_KEY,
        liveKeysAllowed: false,
        encryptionKey: Buffer.alloc(32, 1).toString("base64"),
        webOrigin: TEST_WEB_ORIGIN,
        nodeEnv: "test",
        ...override,
      }),
    });
    h.store.addUser(ADULT, { trialEndsAt: kst("2026-11-27T10:00") });

    const preview = await request(h.app).get("/api/billing/checkout-preview").set(auth("tok-adult"));
    expect(preview.status).toBe(200);
    expect(preview.body).toEqual({ available: false });

    for (const [path, body] of [
      ["/api/billing/age-declaration", { declaration: "adult_19_plus" }],
      ["/api/billing/checkout/start", START_BODY],
      ["/api/billing/checkout/confirm", { checkoutId: "x", authKey: "a", customerKey: "c" }],
      ["/api/billing/retry", { agreeRecurring: true, agreeTermsRefund: true }],
      ["/api/billing/guardian-consents", { guardianName: "홍길동", relation: "mother", email: "p@example.com" }],
    ] as const) {
      const res = await request(h.app).post(path).set(auth("tok-adult")).send(body);
      expect(res.status, path).toBe(403);
      expect(res.body.error.code, path).toBe("billing_unavailable");
    }
    const current = await request(h.app).get("/api/billing/guardian-consents/current").set(auth("tok-adult"));
    expect(current.status).toBe(403);

    const token = "A".repeat(43);
    const publicView = await request(h.app).get(`/api/guardian-consents/${token}`);
    expect(publicView.status).toBe(404);
    expect(publicView.body.error.code).toBe("guardian_token_invalid");
    expect((await request(h.app).post(`/api/guardian-consents/${token}/decision`).send({ decision: "approve", guardianNameConfirm: "x" })).status).toBe(404);
    // revoke는 결제 열림 게이트를 타지 않는다(최종 QA M-1) — 없는 토큰이라 서비스가 404로 끊는다(토스·설정 호출 없음).
    const unknownRevoke = await request(h.app).post(`/api/guardian-consents/${token}/revoke`);
    expect(unknownRevoke.status).toBe(404);
    expect(unknownRevoke.body.error.code).toBe("guardian_token_invalid");
    expect(unknownRevoke.headers["cache-control"]).toBe("no-store");

    const status = await request(h.app).get("/api/billing/status").set(auth("tok-adult"));
    expect(status.body.checkoutAvailable).toBe(false);

    expect(h.tossFactoryCalls()).toBe(0);
    expect(h.toss.calls.issue.length + h.toss.calls.charge.length + h.toss.calls.lookup.length).toBe(0);
    // env가 닫혀 있으면 DB 설정도 읽지 않는다.
    expect(h.store.settingsReads).toBe(0);
  });

  it.each([
    ["2단계 SQL 미적용(설정 null)", null],
    ["checkout_opens_at 없음", { ...OPEN_CHECKOUT_SETTINGS, checkoutOpensAt: null }],
    ["아직 열 시각 전", { ...OPEN_CHECKOUT_SETTINGS, checkoutOpensAt: kst("2027-02-01T00:00") }],
    ["환불 고지 없음", { ...OPEN_CHECKOUT_SETTINGS, refundNotice: " " }],
    ["약관 버전 없음", { ...OPEN_CHECKOUT_SETTINGS, paidTermsVersion: null }],
  ])("DB %s → 닫힘", async (_label, settings) => {
    h = createHarness({ checkoutSettings: settings });
    h.store.addUser(ADULT, { trialEndsAt: kst("2026-11-27T10:00") });
    expect((await startCheckout()).status).toBe(403);
    expect((await request(h.app).get("/api/billing/checkout-preview").set(auth("tok-adult"))).body).toEqual({ available: false });
    expect((await request(h.app).get("/api/billing/status").set(auth("tok-adult"))).body.checkoutAvailable).toBe(false);
    expect(h.tossFactoryCalls()).toBe(0);
  });

  it("M-1 결제가 닫혀 있어도 보호자 철회는 된다 → 해지 예약 / 조회·결정·동의 요청은 여전히 막힘", async () => {
    // 열린 동안 미성년 학생이 보호자 승인 → 결제 성공(active)
    await declare("tok-minor", "minor_under_19");
    const requested = await request(h.app)
      .post("/api/billing/guardian-consents")
      .set(auth("tok-minor"))
      .send({ guardianName: "김보호", relation: "mother", email: "guardian@example.com" });
    expect(requested.status).toBe(201);
    const consentToken = h.notifier.lastConsentToken();
    const approved = await request(h.app).post(`/api/guardian-consents/${consentToken}/decision`).send({ decision: "approve", guardianNameConfirm: "김보호" });
    expect(approved.status).toBe(200);
    const revokeToken = h.notifier.lastRevokeToken();
    const started = await startCheckout("tok-minor");
    expect(started.status).toBe(200);
    const { checkoutId, customerKey } = started.body as { checkoutId: string; customerKey: string };
    expect((await confirm("tok-minor", checkoutId, "auth-key-minor-RAW", customerKey)).body.outcome).toBe("succeeded");
    expect(h.store.subscriptions()[0]).toMatchObject({ status: "active" });

    // 긴급 닫기(checkout_opens_at = null)
    h.store.setCheckoutSettings({ ...OPEN_CHECKOUT_SETTINGS, checkoutOpensAt: null });
    expect((await request(h.app).get("/api/billing/status").set(auth("tok-minor"))).body.checkoutAvailable).toBe(false);
    const tossCallsBefore = h.toss.calls.issue.length + h.toss.calls.charge.length + h.toss.calls.lookup.length;

    // 새 결제를 여는 동작은 계속 게이트를 탄다
    const view = await request(h.app).get(`/api/guardian-consents/${consentToken}`);
    expect(view.status).toBe(404);
    expect(view.body.error.code).toBe("guardian_token_invalid");
    const decision = await request(h.app).post(`/api/guardian-consents/${consentToken}/decision`).send({ decision: "decline", guardianNameConfirm: "김보호" });
    expect(decision.status).toBe(404);
    expect(decision.body.error.code).toBe("guardian_token_invalid");
    const again = await request(h.app)
      .post("/api/billing/guardian-consents")
      .set(auth("tok-minor"))
      .send({ guardianName: "김보호", relation: "mother", email: "guardian@example.com" });
    expect(again.status).toBe(403);
    expect(again.body.error.code).toBe("billing_unavailable");
    expect(h.store.guardians()[0]?.status).toBe("approved");

    // 철회는 닫힌 동안에도 된다 → 해지 예약, 이미 결제한 기간까지 이용
    const revoked = await request(h.app).post(`/api/guardian-consents/${revokeToken}/revoke`);
    expect(revoked.status).toBe(200);
    expect(revoked.headers["cache-control"]).toBe("no-store");
    expect(revoked.headers["referrer-policy"]).toBe("no-referrer");
    expect(revoked.body).toMatchObject({ state: "revoked", provider: "toss" });
    expect(typeof revoked.body.usableUntil).toBe("string");
    expect(JSON.stringify(revoked.body)).not.toContain(revokeToken);
    expect(h.store.subscriptions()[0]).toMatchObject({ status: "cancel_scheduled", nextBillingAt: null });
    expect(h.store.guardians()[0]?.status).toBe("revoked");
    // 재사용은 그대로 409
    const reused = await request(h.app).post(`/api/guardian-consents/${revokeToken}/revoke`);
    expect(reused.status).toBe(409);
    expect(reused.body.error.details).toEqual({ state: "revoked" });
    // 철회는 토스를 부르지 않는다
    expect(h.toss.calls.issue.length + h.toss.calls.charge.length + h.toss.calls.lookup.length).toBe(tossCallsBefore);
    for (const line of consoleOutput) expect(line).not.toContain(revokeToken);
  });

  it("L-2 보호자 토큰 경로에 깨진 JSON·큰 본문 → 400/413, 로그에 토큰 원문 없음", async () => {
    const token = "B".repeat(43);
    const broken = await request(h.app)
      .post(`/api/guardian-consents/${token}/decision`)
      .set("Content-Type", "application/json")
      .send('{"decision":');
    expect(broken.status).toBe(400);
    expect(broken.body.error.code).toBe("validation_error");
    const big = await request(h.app)
      .post(`/api/guardian-consents/${token}/revoke`)
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ pad: "x".repeat(200 * 1024) }));
    expect(big.status).toBe(413);
    const logged = consoleOutput.join("\n");
    expect(logged).toContain("/api/guardian-consents/:token/decision");
    expect(logged).toContain("/api/guardian-consents/:token/revoke");
    expect(logged).not.toContain(token);
  });

  it("열려 있으면 status.checkoutAvailable = true", async () => {
    const res = await request(h.app).get("/api/billing/status").set(auth("tok-adult"));
    expect(res.status).toBe(200);
    expect(res.body.checkoutAvailable).toBe(true);
    expect(res.body.entitlement).toBe("expired");
  });

  it("인증이 없으면 401(게이트보다 먼저)", async () => {
    expect((await request(h.app).post("/api/billing/checkout/start").send(START_BODY)).status).toBe(401);
    expect((await request(h.app).get("/api/billing/checkout-preview")).status).toBe(401);
  });
});

describe("② 정상 흐름 start → confirm → succeeded", () => {
  it("연령 신고 → 미리보기 → 시작 → 확인 → active, status basic_active", async () => {
    const declared = await declare("tok-adult", "adult_19_plus");
    expect(declared.status).toBe(200);
    expect(declared.body).toEqual({ declaration: "adult_19_plus", declaredAt: h.now().toISOString() });

    const preview = await request(h.app).get("/api/billing/checkout-preview").set(auth("tok-adult"));
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({
      available: true,
      blocker: null,
      ageDeclaration: "adult_19_plus",
      plan: { id: "basic_monthly", name: "Basic", amount: 27000, interval: "month" },
      todayAmount: 27000,
      nextBillingDate: "2027-02-10",
      anchorDay: 10,
      termsVersion: "terms-v1.2",
      refundPolicyVersion: "refund-v1",
      refundNotice: OPEN_CHECKOUT_SETTINGS.refundNotice,
      refundPolicyUrl: "https://pocketq.test/refund",
      freeAccessNotice: { willForfeit: false },
      retry: null,
      otherProvider: null,
    });

    const start = await startCheckout();
    expect(start.status).toBe(200);
    const { checkoutId, customerKey } = start.body as { checkoutId: string; customerKey: string };
    expect(start.body).toEqual({
      checkoutId,
      customerKey,
      clientKey: TEST_CLIENT_KEY,
      successUrl: `${TEST_WEB_ORIGIN}/billing/checkout/success?checkoutId=${checkoutId}`,
      failUrl: `${TEST_WEB_ORIGIN}/billing/checkout/fail?checkoutId=${checkoutId}`,
    });
    expect(customerKey).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(JSON.stringify(start.body)).not.toContain(TEST_SECRET_KEY);

    const consent = h.store.consents()[0];
    expect(consent).toMatchObject({
      userId: ADULT,
      termsVersion: "terms-v1.2",
      refundPolicyVersion: "refund-v1",
      shownAmount: 27000,
      shownInterval: "month",
      shownNextBillingDate: "2027-02-10",
      ageDeclaration: "adult_19_plus",
      guardianConsentId: null,
    });

    const done = await confirm("tok-adult", checkoutId, "auth-key-RAW-0001", customerKey);
    expect(done.status).toBe(200);
    expect(done.body).toEqual({
      outcome: "succeeded",
      // 2027-01-10 14:00 KST 결제 → 결제일 2/10, 이용 기간 끝 2/11 00:00 KST
      subscription: { currentPeriodEnd: "2027-02-10T15:00:00.000Z", nextBillingDate: "2027-02-10" },
      card: { company: "현대", numberMasked: "****123*" },
    });

    const [sub] = h.store.subscriptions();
    expect(sub).toMatchObject({ status: "active", billingAnchorDay: 10, provider: "toss" });
    expect(sub?.nextBillingAt?.toISOString()).toBe("2027-02-09T15:00:00.000Z");
    const [order] = h.store.orders();
    expect(order).toMatchObject({ status: "paid", kind: "initial", amount: 27000 });
    expect(order?.orderId).toMatch(/^[A-Za-z0-9_-]{6,64}$/);
    expect(h.toss.calls.charge[0]?.idempotencyKey).toBe(order?.orderId);
    const [method] = h.store.methods();
    expect(method?.billingKeyEncrypted.startsWith("v1:")).toBe(true);
    expect(method?.billingKeyEncrypted).not.toContain(FAKE_BILLING_KEY_PREFIX);
    // fake 기본 발급 응답은 테스트 키 실제 응답처럼 최상위 cardCompany가 없고 card.issuerCode "61"만 있다 → 코드표로 "현대" 저장.
    expect(method?.cardCompany).toBe("현대");

    const status = await request(h.app).get("/api/billing/status").set(auth("tok-adult"));
    expect(status.body).toMatchObject({ entitlement: "basic_active", canUseAi: true, notice: null });
  });

  it("체험 중 결제는 남은 무료 기간 소멸을 서버 문구로 고지한다(Q-O14)", async () => {
    h.store.addUser(ADULT, { trialEndsAt: kst("2027-01-14T10:00") });
    await declare("tok-adult", "adult_19_plus");
    const preview = await request(h.app).get("/api/billing/checkout-preview").set(auth("tok-adult"));
    expect(preview.body.freeAccessNotice).toEqual({
      willForfeit: true,
      freeAccessEndAt: kst("2027-01-14T10:00").toISOString(),
      message: "지금 결제하면 남은 무료 이용 기간(1월 14일까지)은 사라지고, 오늘부터 Basic 이용 기간이 시작돼요.",
    });
  });

  it("정책 2026-12 §5: 체험 중에는 구독 신청을 막는다 — 미리보기 blocker free_access_active, start 409, 카드 등록·결제 없음", async () => {
    h.store.addUser(ADULT, { trialEndsAt: kst("2027-01-14T10:00") });
    await declare("tok-adult", "adult_19_plus");
    const preview = await request(h.app).get("/api/billing/checkout-preview").set(auth("tok-adult"));
    expect(preview.body.blocker).toBe("free_access_active");
    const start = await request(h.app).post("/api/billing/checkout/start").set(auth("tok-adult")).send(START_BODY);
    expect(start.status).toBe(409);
    expect(start.body.error).toMatchObject({ code: "free_access_active", message: "무료 체험이 끝난 뒤 구독할 수 있어요. 체험 기간에는 카드 등록이나 결제 없이 이용하세요." });
    expect(h.store.sessions()).toHaveLength(0);
    expect(h.store.consents()).toHaveLength(0);
    expect(h.toss.calls.charge).toHaveLength(0);

    // 체험이 끝나면 바로 신청할 수 있다.
    h.setNow(kst("2027-01-14T10:00"));
    const after = await request(h.app).get("/api/billing/checkout-preview").set(auth("tok-adult"));
    expect(after.body.blocker).toBeNull();
  });
});

describe("카드사 이름: 발급 응답 최상위 cardCompany가 없으면 card.issuerCode 코드표로 채운다", () => {
  it("cardCompany 없음 + issuerCode '61' → 현대(응답·저장 모두)", async () => {
    const { checkoutId, customerKey } = await adultStarted();
    h.toss.queueIssue({ type: "success", issuerCode: "61" });
    const done = await confirm("tok-adult", checkoutId, "auth-key-RAW-CC61", customerKey);
    expect(done.body).toMatchObject({ outcome: "succeeded", card: { company: "현대", numberMasked: "****123*" } });
    expect(h.store.methods()[0]?.cardCompany).toBe("현대");
  });

  it("cardCompany 없음 + issuerCode '41' → 신한, 구독 조회에도 같은 이름", async () => {
    const { checkoutId, customerKey } = await adultStarted();
    h.toss.queueIssue({ type: "success", issuerCode: "41" });
    const done = await confirm("tok-adult", checkoutId, "auth-key-RAW-CC41", customerKey);
    expect(done.body).toMatchObject({ outcome: "succeeded", card: { company: "신한", numberMasked: "****123*" } });
    expect(h.store.methods()[0]?.cardCompany).toBe("신한");
    const sub = await request(h.app).get("/api/billing/subscription").set(auth("tok-adult"));
    expect(sub.body.card).toEqual({ company: "신한", numberMasked: "****123*" });
  });

  it("최상위 cardCompany가 있으면 issuerCode보다 우선", async () => {
    const { checkoutId, customerKey } = await adultStarted();
    h.toss.queueIssue({ type: "success", cardCompany: "롯데", issuerCode: "61" });
    const done = await confirm("tok-adult", checkoutId, "auth-key-RAW-CCTOP", customerKey);
    expect(done.body).toMatchObject({ outcome: "succeeded", card: { company: "롯데" } });
    expect(h.store.methods()[0]?.cardCompany).toBe("롯데");
  });

  it("모르는 issuerCode면 지어내지 않고 null", async () => {
    const { checkoutId, customerKey } = await adultStarted();
    h.toss.queueIssue({ type: "success", issuerCode: "99" });
    const done = await confirm("tok-adult", checkoutId, "auth-key-RAW-CC99", customerKey);
    expect(done.body).toMatchObject({ outcome: "succeeded", card: { company: null, numberMasked: "****123*" } });
    expect(h.store.methods()[0]?.cardCompany).toBeNull();
  });
});

describe("③ 결제 거절 → incomplete → retry", () => {
  it("payment_failed, Basic 미활성, 재시도로 성공", async () => {
    const { checkoutId, customerKey } = await adultStarted();
    h.toss.queueCharge({ type: "decline" });
    const failed = await confirm("tok-adult", checkoutId, "auth-key-RAW-0002", customerKey);
    expect(failed.status).toBe(200);
    expect(failed.body).toEqual({
      outcome: "payment_failed",
      failure: { code: "REJECT_CARD_PAYMENT", message: "한도초과 혹은 잔액부족으로 결제에 실패했습니다." },
      card: { company: "현대", numberMasked: "****123*" },
    });
    expect(h.store.subscriptions()[0]?.status).toBe("incomplete");
    const status = await request(h.app).get("/api/billing/status").set(auth("tok-adult"));
    expect(status.body.canUseAi).toBe(false);

    const preview = await request(h.app).get("/api/billing/checkout-preview").set(auth("tok-adult"));
    expect(preview.body.blocker).toBeNull();
    expect(preview.body.retry).toEqual({
      available: true,
      card: { company: "현대", numberMasked: "****123*" },
      lastFailureMessage: "한도초과 혹은 잔액부족으로 결제에 실패했습니다.",
      consentRequired: false,
    });

    h.setNow(new Date(h.now().getTime() + 60_000));
    const retried = await request(h.app).post("/api/billing/retry").set(auth("tok-adult")).send({ agreeRecurring: true, agreeTermsRefund: true });
    expect(retried.status).toBe(200);
    expect(retried.body.outcome).toBe("succeeded");
    expect(h.store.subscriptions()[0]?.status).toBe("active");
    expect(h.store.orders().map((o) => [o.kind, o.status])).toEqual([
      ["initial", "failed"],
      ["retry", "paid"],
    ]);
    expect(h.toss.calls.issue).toHaveLength(1);
    expect(h.toss.actualCharges).toBe(1);
    expect((await request(h.app).get("/api/billing/status").set(auth("tok-adult"))).body.canUseAi).toBe(true);
  });

  it("Q-O7: 24시간 안이면 동의 없이(빈 본문) 재결제, 지나면 400 consentRequired → 동의와 함께 보내면 진행", async () => {
    const { checkoutId, customerKey } = await adultStarted();
    h.toss.queueCharge({ type: "decline" }, { type: "decline" });
    await confirm("tok-adult", checkoutId, "auth-key-RAW-0702", customerKey);
    const consentsBefore = h.store.consents().length;

    h.setNow(new Date(h.now().getTime() + 60_000));
    const reuse = await request(h.app).post("/api/billing/retry").set(auth("tok-adult")).send({});
    expect(reuse.status).toBe(200);
    expect(reuse.body.outcome).toBe("payment_failed");
    expect(h.store.consents()).toHaveLength(consentsBefore);

    h.setNow(new Date(h.now().getTime() + 25 * 3600 * 1000));
    const preview = await request(h.app).get("/api/billing/checkout-preview").set(auth("tok-adult"));
    expect(preview.body.retry.consentRequired).toBe(true);
    const stale = await request(h.app).post("/api/billing/retry").set(auth("tok-adult")).send({});
    expect(stale.status).toBe(400);
    expect(stale.body.error).toMatchObject({ code: "validation_error", details: { consentRequired: true } });
    expect(h.toss.calls.charge).toHaveLength(2);

    const partial = await request(h.app).post("/api/billing/retry").set(auth("tok-adult")).send({ agreeRecurring: true });
    expect(partial.status).toBe(400);

    const agreed = await request(h.app).post("/api/billing/retry").set(auth("tok-adult")).send({ agreeRecurring: true, agreeTermsRefund: true });
    expect(agreed.body.outcome).toBe("succeeded");
    expect(h.store.consents()).toHaveLength(consentsBefore + 1);
  });

  it("재결제할 incomplete 구독이 없으면 409 conflict", async () => {
    await declare("tok-adult", "adult_19_plus");
    const res = await request(h.app).post("/api/billing/retry").set(auth("tok-adult")).send({ agreeRecurring: true, agreeTermsRefund: true });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("conflict");
  });

  it("동의 두 개가 없으면 400(validation_error)", async () => {
    await declare("tok-adult", "adult_19_plus");
    expect((await startCheckout("tok-adult", { ...START_BODY, agreeRecurring: false })).status).toBe(400);
    expect((await startCheckout("tok-adult", { planId: "basic_monthly", agreeRecurring: true, shownNextBillingDate: "2027-02-10" })).status).toBe(400);
  });
});

describe("④⑤⑥ 연타·세션·재방문 — 결제 1건", () => {
  it("④ 같은 authKey로 confirm 5개 동시 → 빌링키 발급 1회·결제 1회, 모두 같은 결과", async () => {
    const { checkoutId, customerKey } = await adultStarted();
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => confirm("tok-adult", checkoutId, "auth-key-RAW-0004", customerKey)),
    );
    expect(responses.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(responses.map((r) => (r.body as { outcome: string }).outcome)).toEqual(Array(5).fill("succeeded"));
    expect(h.toss.calls.issue).toHaveLength(1);
    expect(h.toss.calls.charge).toHaveLength(1);
    expect(h.store.orders()).toHaveLength(1);
  });

  it("⑤ 세션 2개 — 이전 세션은 대체되고, 결제 중엔 새 세션을 열 수 없다. 결제 1회", async () => {
    await declare("tok-adult", "adult_19_plus");
    const first = (await startCheckout()).body as { checkoutId: string; customerKey: string };
    const second = (await startCheckout()).body as { checkoutId: string; customerKey: string };
    expect(second.customerKey).toBe(first.customerKey);

    const stale = await confirm("tok-adult", first.checkoutId, "auth-key-RAW-0005a", first.customerKey);
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe("checkout_session_invalid");
    expect(h.toss.calls.issue).toHaveLength(0);

    const hold = h.toss.holdCharges();
    const pending = confirm("tok-adult", second.checkoutId, "auth-key-RAW-0005b", second.customerKey);
    await vi.waitFor(() => expect(h.toss.calls.charge).toHaveLength(1));
    const blocked = await startCheckout();
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe("conflict");
    const concurrentOld = await confirm("tok-adult", first.checkoutId, "auth-key-RAW-0005c", first.customerKey);
    expect(concurrentOld.status).toBe(409);
    hold.release();
    expect((await pending).body.outcome).toBe("succeeded");
    expect(h.toss.actualCharges).toBe(1);
    expect(h.toss.calls.charge).toHaveLength(1);
  });

  it("⑥ 같은 authKey로 다시 돌아오면(새로고침) 토스를 부르지 않고 같은 본문", async () => {
    const { checkoutId, customerKey } = await adultStarted();
    const firstRes = await confirm("tok-adult", checkoutId, "auth-key-RAW-0006", customerKey);
    const callsBefore = { ...h.toss.calls, issue: h.toss.calls.issue.length, charge: h.toss.calls.charge.length, lookup: h.toss.calls.lookup.length };
    const again = await confirm("tok-adult", checkoutId, "auth-key-RAW-0006", customerKey);
    expect(again.status).toBe(200);
    expect(again.body).toEqual(firstRes.body);
    expect(h.toss.calls.issue).toHaveLength(callsBefore.issue);
    expect(h.toss.calls.charge).toHaveLength(callsBefore.charge);
    expect(h.toss.calls.lookup).toHaveLength(callsBefore.lookup);
    // 다른 authKey로 끝난 세션을 다시 쓰면 409
    expect((await confirm("tok-adult", checkoutId, "auth-key-RAW-other", customerKey)).status).toBe(409);
    // 남의 세션은 409
    expect((await confirm("tok-other", checkoutId, "auth-key-RAW-0006", customerKey)).status).toBe(409);
  });

  it("이미 구독 중이면 start 409 already_subscribed", async () => {
    const { checkoutId, customerKey } = await adultStarted();
    await confirm("tok-adult", checkoutId, "auth-key-RAW-0007", customerKey);
    const res = await startCheckout();
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("already_subscribed");
    const preview = await request(h.app).get("/api/billing/checkout-preview").set(auth("tok-adult"));
    expect(preview.body.blocker).toBe("already_subscribed");
  });
});

describe("⑦ 응답 유실", () => {
  it("타임아웃 → 조회 DONE → succeeded", async () => {
    const { checkoutId, customerKey } = await adultStarted();
    h.toss.queueCharge({ type: "timeout_after_charge" });
    const res = await confirm("tok-adult", checkoutId, "auth-key-RAW-0008", customerKey);
    expect(res.body.outcome).toBe("succeeded");
    expect(h.toss.calls.lookup).toHaveLength(1);
    expect(h.toss.actualCharges).toBe(1);
    expect(h.store.subscriptions()[0]?.status).toBe("active");
  });

  it("타임아웃 → NOT_FOUND → processing, 재청구 0, 5분 뒤 failed, 그 뒤 재시도 가능", async () => {
    const { checkoutId, customerKey } = await adultStarted();
    h.toss.queueCharge({ type: "timeout_before_charge" });
    const res = await confirm("tok-adult", checkoutId, "auth-key-RAW-0009", customerKey);
    expect(res.body).toEqual({ outcome: "processing", card: { company: "현대", numberMasked: "****123*" } });
    expect(h.store.orders()[0]?.status).toBe("unknown");

    // 같은 authKey로 다시 와도(웹 폴링) 다시 청구하지 않는다 — 조회만.
    const again = await confirm("tok-adult", checkoutId, "auth-key-RAW-0009", customerKey);
    expect(again.body.outcome).toBe("processing");
    expect(h.toss.calls.charge).toHaveLength(1);

    // 진행 중 주문이 있으면 새 결제 세션을 열지 않는다.
    expect((await startCheckout()).status).toBe(409);
    const retryWhileInflight = await request(h.app).post("/api/billing/retry").set(auth("tok-adult")).send({ agreeRecurring: true, agreeTermsRefund: true });
    expect(retryWhileInflight.body.outcome).toBe("processing");
    expect(h.toss.calls.charge).toHaveLength(1);

    h.setNow(new Date(h.now().getTime() + 6 * 60 * 1000));
    const settled = await confirm("tok-adult", checkoutId, "auth-key-RAW-0009", customerKey);
    expect(settled.body.outcome).toBe("payment_failed");
    expect(h.store.orders()[0]?.status).toBe("failed");
    expect(h.toss.actualCharges).toBe(0);

    const retried = await request(h.app).post("/api/billing/retry").set(auth("tok-adult")).send({ agreeRecurring: true, agreeTermsRefund: true });
    expect(retried.body.outcome).toBe("succeeded");
    expect(h.toss.actualCharges).toBe(1);
  });

  it("토스 5xx → unknown → 조회로 정리(5xx 응답만으로 실패 단정 안 함)", async () => {
    const { checkoutId, customerKey } = await adultStarted();
    h.toss.queueCharge({ type: "server_error" });
    const res = await confirm("tok-adult", checkoutId, "auth-key-RAW-0010", customerKey);
    expect(res.body.outcome).toBe("processing");
    expect(h.toss.calls.lookup).toHaveLength(1);
  });

  it("토스 키 오류(401) → 502 billing_provider_error", async () => {
    const { checkoutId, customerKey } = await adultStarted();
    h.toss.queueCharge({ type: "credential_error" });
    const res = await confirm("tok-adult", checkoutId, "auth-key-RAW-0011", customerKey);
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe("billing_provider_error");
    expect(h.store.orders()[0]?.status).toBe("failed");
  });

  it("빌링키 발급 실패(4xx) → auth_failed(HTTP 200), 발급 네트워크 오류 → 502", async () => {
    const first = await adultStarted();
    h.toss.queueIssue({ type: "fail", status: 400, code: "INVALID_CARD_NUMBER", message: "카드번호를 다시 확인해주세요." });
    const failed = await confirm("tok-adult", first.checkoutId, "auth-key-RAW-0012", first.customerKey);
    expect(failed.status).toBe(200);
    expect(failed.body).toEqual({ outcome: "auth_failed", failure: { code: "INVALID_CARD_NUMBER", message: "카드번호를 다시 확인해주세요." } });
    expect(h.toss.calls.charge).toHaveLength(0);

    const second = (await startCheckout()).body as { checkoutId: string; customerKey: string };
    h.toss.queueIssue({ type: "network" });
    const res = await confirm("tok-adult", second.checkoutId, "auth-key-RAW-0013", second.customerKey);
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe("billing_provider_error");
  });
});

describe("MEDIUM-1 세션 고착 방지·회복 (장애 주입)", () => {
  it("빌링키 발급 후 저장소 오류 → 500, 세션 started로 해제 → 같은 authKey 재확인은 재발급 없이 이어서 성공(청구 1회)", async () => {
    const { checkoutId, customerKey } = await adultStarted();
    h.store.failNext.createIncompleteSubscription = true;
    const failed = await confirm("tok-adult", checkoutId, "auth-key-RAW-M1a", customerKey);
    expect(failed.status).toBe(500);
    const session = h.store.sessions().find((row) => row.id === checkoutId);
    expect(session?.status).toBe("started");
    expect(session?.billingMethodId).not.toBeNull();
    expect(h.toss.calls.charge).toHaveLength(0);

    const recovered = await confirm("tok-adult", checkoutId, "auth-key-RAW-M1a", customerKey);
    expect(recovered.status).toBe(200);
    expect(recovered.body.outcome).toBe("succeeded");
    expect(h.toss.calls.issue).toHaveLength(1);
    expect(h.toss.actualCharges).toBe(1);
    expect(h.store.methods()).toHaveLength(1);
  });

  it("승인 후 RPC 실패 → 500, 주문 unknown·세션 processing → 같은 authKey 재확인이 조회로 성공 반영(재청구 0)", async () => {
    const { checkoutId, customerKey } = await adultStarted();
    h.store.failNext.applyInitialPayment = true;
    const failed = await confirm("tok-adult", checkoutId, "auth-key-RAW-M1b", customerKey);
    expect(failed.status).toBe(500);
    expect(h.store.orders()[0]?.status).toBe("unknown");
    expect(h.store.sessions().find((row) => row.id === checkoutId)?.status).toBe("processing");
    expect(h.toss.actualCharges).toBe(1);

    const recovered = await confirm("tok-adult", checkoutId, "auth-key-RAW-M1b", customerKey);
    expect(recovered.body.outcome).toBe("succeeded");
    expect(h.toss.calls.charge).toHaveLength(1);
    expect(h.toss.calls.lookup).toHaveLength(1);
    expect(h.store.subscriptions()[0]?.status).toBe("active");
  });

  it("승인 후 서버가 죽어 confirming에 고착(주문 pending) → 2분 전엔 인수 안 함, 2분 뒤 재확인이 인수해 조회로 성공(재청구 0)", async () => {
    const { checkoutId, customerKey } = await adultStarted();
    h.store.failNext.applyInitialPayment = true;
    await confirm("tok-adult", checkoutId, "auth-key-RAW-M1c", customerKey);
    // 해제도 못 하고 죽은 상황을 만든다: 세션 confirming, 주문 pending
    const order = h.store.orders()[0];
    h.store.patchOrder(order?.id ?? "", { status: "pending" });
    h.store.patchSession(checkoutId, { status: "confirming", result: null, updatedAt: h.now() });

    // 2분 뒤 여러 탭이 동시에 재확인해도 하나만 인수하고 청구는 그대로 1회
    h.setNow(new Date(h.now().getTime() + 3 * 60 * 1000));
    const responses = await Promise.all([1, 2, 3].map(() => confirm("tok-adult", checkoutId, "auth-key-RAW-M1c", customerKey)));
    expect(responses.map((r) => (r.body as { outcome: string }).outcome)).toContain("succeeded");
    expect(h.toss.actualCharges).toBe(1);
    expect(h.toss.calls.charge).toHaveLength(1);
    expect(h.toss.calls.issue).toHaveLength(1);
    expect(h.store.subscriptions()[0]?.status).toBe("active");
    const again = await confirm("tok-adult", checkoutId, "auth-key-RAW-M1c", customerKey);
    expect(again.body.outcome).toBe("succeeded");
  });

  it("빌링키 발급 전 고착(confirming, 주문 없음) → 2분 뒤 인수해 처음부터 진행, start도 다시 가능", async () => {
    const { checkoutId, customerKey } = await adultStarted();
    h.store.patchSession(checkoutId, { status: "confirming", authKeyHash: sha256Hex("auth-key-RAW-M1d"), updatedAt: h.now() });
    h.setNow(new Date(h.now().getTime() + 3 * 60 * 1000));
    const res = await confirm("tok-adult", checkoutId, "auth-key-RAW-M1d", customerKey);
    expect(res.body.outcome).toBe("succeeded");
    expect(h.toss.actualCharges).toBe(1);
  });

  it("고착 세션 인수 전에도 customerKey를 검사한다", async () => {
    const { checkoutId } = await adultStarted();
    h.store.patchSession(checkoutId, { status: "confirming", authKeyHash: sha256Hex("auth-key-RAW-M1e"), updatedAt: h.now() });
    h.setNow(new Date(h.now().getTime() + 3 * 60 * 1000));
    const res = await confirm("tok-adult", checkoutId, "auth-key-RAW-M1e", "99999999-9999-4999-8999-999999999999");
    expect(res.status).toBe(403);
    expect(h.toss.calls.issue).toHaveLength(0);
  });
});

describe("LOW-2 다음 결제일 형식", () => {
  it.each(["2026-02-30", "2027-13-01", "2027-04-31", "2027-1-10"])("%s → 400 validation_error", async (date) => {
    await declare("tok-adult", "adult_19_plus");
    const res = await startCheckout("tok-adult", { ...START_BODY, shownNextBillingDate: date });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");
  });

  it("윤년 2028-02-29는 통과", async () => {
    await declare("tok-adult", "adult_19_plus");
    expect((await startCheckout("tok-adult", { ...START_BODY, shownNextBillingDate: "2028-02-29" })).status).toBe(200);
  });
});

describe("⑧⑨ 금액 조작·customerKey", () => {
  it("⑧ 본문의 금액은 무시하고 plans 금액으로 청구한다", async () => {
    await declare("tok-adult", "adult_19_plus");
    const start = await startCheckout("tok-adult", { ...START_BODY, amount: 100, todayAmount: 1 });
    expect(start.status).toBe(200);
    const { checkoutId, customerKey } = start.body as { checkoutId: string; customerKey: string };
    await request(h.app)
      .post("/api/billing/checkout/confirm")
      .set(auth("tok-adult"))
      .send({ checkoutId, authKey: "auth-key-RAW-0014", customerKey, amount: 100 });
    expect(h.toss.calls.charge[0]?.amount).toBe(27000);
    expect(h.store.orders()[0]?.amount).toBe(27000);
    expect(h.store.consents()[0]?.shownAmount).toBe(27000);
  });

  it("⑨ customerKey가 다르면 403, 토스 0회, 경고 로그는 마스킹", async () => {
    const { checkoutId, customerKey } = await adultStarted();
    const forged = "99999999-9999-4999-8999-999999999999";
    const res = await confirm("tok-adult", checkoutId, "auth-key-RAW-0015", forged);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("customer_key_mismatch");
    expect(h.toss.calls.issue).toHaveLength(0);
    const joined = consoleOutput.join("\n");
    expect(joined).toContain("customerKey 불일치");
    expect(joined).not.toContain(forged);
    expect(joined).not.toContain(customerKey);
    // 세션은 그대로 — 올바른 값으로는 계속할 수 있다.
    expect((await confirm("tok-adult", checkoutId, "auth-key-RAW-0015", customerKey)).body.outcome).toBe("succeeded");
  });
});

describe("⑩⑪ 연령·보호자·다른 결제사", () => {
  it("연령 미신고면 start 409 age_declaration_required", async () => {
    const res = await startCheckout();
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("age_declaration_required");
    const preview = await request(h.app).get("/api/billing/checkout-preview").set(auth("tok-adult"));
    expect(preview.body.blocker).toBe("age_declaration_required");
  });

  it("⑩ 미성년 우회 403 / 미성년→성인 409 / 성인→미성년 허용", async () => {
    expect((await declare("tok-minor", "minor_under_19")).status).toBe(200);
    const blocked = await startCheckout("tok-minor");
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe("guardian_consent_required");
    const preview = await request(h.app).get("/api/billing/checkout-preview").set(auth("tok-minor"));
    expect(preview.body.blocker).toBe("guardian_consent_required");

    const flip = await declare("tok-minor", "adult_19_plus");
    expect(flip.status).toBe(409);
    expect(flip.body.error.code).toBe("conflict");
    expect(h.store.profile(MINOR)?.ageDeclaration).toBe("minor_under_19");

    expect((await declare("tok-adult", "adult_19_plus")).status).toBe(200);
    expect((await declare("tok-adult", "minor_under_19")).status).toBe(200);
    expect(h.toss.calls.issue).toHaveLength(0);
  });

  it("⑩ 보호자가 거절했으면 여전히 403", async () => {
    await declare("tok-minor", "minor_under_19");
    await request(h.app).post("/api/billing/guardian-consents").set(auth("tok-minor")).send({ guardianName: "김보호", relation: "mother", email: "guardian@example.com" });
    const token = h.notifier.lastConsentToken();
    await request(h.app).post(`/api/guardian-consents/${token}/decision`).send({ decision: "decline", guardianNameConfirm: "김보호" });
    const res = await startCheckout("tok-minor");
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("guardian_consent_required");
  });

  it("⑪ Apple 구독 진행 중이면 409 subscription_exists_other_provider, preview other_provider", async () => {
    h.store.addSubscription({ userId: APPLE, provider: "apple", status: "active", currentPeriodEnd: kst("2027-02-01T00:00") });
    await declare("tok-apple", "adult_19_plus");
    const res = await startCheckout("tok-apple");
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("subscription_exists_other_provider");
    const preview = await request(h.app).get("/api/billing/checkout-preview").set(auth("tok-apple"));
    expect(preview.body).toMatchObject({ blocker: "other_provider", otherProvider: { provider: "apple", status: "active" } });
  });
});

describe("⑬ 비밀값이 로그·응답·저장 원문에 없다", () => {
  it("전체 흐름의 console 출력·응답 본문·raw_response에 시크릿 키·빌링키·authKey 원문이 없다", async () => {
    const bodies: string[] = [];
    await declare("tok-adult", "adult_19_plus");
    const start = await startCheckout();
    bodies.push(JSON.stringify(start.body));
    const { checkoutId, customerKey } = start.body as { checkoutId: string; customerKey: string };
    h.toss.queueCharge({ type: "decline" });
    bodies.push(JSON.stringify((await confirm("tok-adult", checkoutId, "auth-key-RAW-SECRET-13", customerKey)).body));
    h.toss.queueCharge({ type: "timeout_after_charge" });
    h.setNow(new Date(h.now().getTime() + 60_000));
    const retried = await request(h.app).post("/api/billing/retry").set(auth("tok-adult")).send({ agreeRecurring: true, agreeTermsRefund: true });
    expect(retried.body.outcome).toBe("succeeded");
    bodies.push(JSON.stringify(retried.body));
    bodies.push(JSON.stringify((await request(h.app).get("/api/billing/checkout-preview").set(auth("tok-adult"))).body));
    bodies.push(JSON.stringify((await request(h.app).get("/api/billing/status").set(auth("tok-adult"))).body));

    const stored = JSON.stringify({ attempts: h.store.attempts(), sessions: h.store.sessions(), methods: h.store.methods() });
    const haystack = [...consoleOutput, ...bodies, stored].join("\n");
    expect(haystack).not.toContain(TEST_SECRET_KEY);
    expect(haystack).not.toContain(FAKE_BILLING_KEY_PREFIX);
    expect(haystack).not.toContain("auth-key-RAW-SECRET-13");
    expect(JSON.stringify(h.store.attempts().map((a) => a.rawResponse))).not.toMatch(/billingKey|customerKey|secret/i);
  });
});

describe("정책 2026-12 P1b — 결제 동의의 consent_events, IP·UA 저장 0", () => {
  it("start: IP·User-Agent 헤더를 보내도 subscription_consents에 남지 않고, paid_subscription 1건", async () => {
    await declare("tok-adult", "adult_19_plus");
    const res = await request(h.app)
      .post("/api/billing/checkout/start")
      .set(auth("tok-adult"))
      .set("X-Forwarded-For", "198.51.100.23")
      .set("User-Agent", "SecretBrowser/9.9")
      .send(START_BODY);
    expect(res.status).toBe(200);
    const [consent] = h.store.consents();
    expect(consent).toMatchObject({ ip: null, userAgent: null });
    expect(h.consent.events.map((e) => [e.consentType, e.action, e.subjectUserId, e.retentionClass, e.idempotencyKey, e.scope])).toEqual([
      [
        "paid_subscription",
        "agree",
        ADULT,
        "transaction_5y",
        `paid:${consent?.id ?? ""}`,
        { subscriptionConsentId: consent?.id, shownAmount: 27000, interval: "month", provider: "toss" },
      ],
    ]);
    expect(JSON.stringify(h.consent.events)).not.toMatch(/198\.51\.100\.23|SecretBrowser/);
  });

  it("retry(동의와 함께): 새 subscription_consents마다 paid_subscription 1건, 재사용(빈 본문)은 0건", async () => {
    const { checkoutId, customerKey } = await adultStarted();
    h.toss.queueCharge({ type: "decline" }, { type: "decline" });
    await confirm("tok-adult", checkoutId, "auth-key-RAW-P1B", customerKey);
    expect(h.consent.events).toHaveLength(1);
    h.setNow(new Date(h.now().getTime() + 60_000));
    await request(h.app).post("/api/billing/retry").set(auth("tok-adult")).send({});
    expect(h.consent.events).toHaveLength(1);
    const agreed = await request(h.app).post("/api/billing/retry").set(auth("tok-adult")).set("User-Agent", "SecretBrowser/9.9").send({ agreeRecurring: true, agreeTermsRefund: true });
    expect(agreed.status).toBe(200);
    const consents = h.store.consents();
    expect(consents.every((c) => c.ip === null && c.userAgent === null)).toBe(true);
    expect(h.consent.events.map((e) => e.idempotencyKey)).toEqual(consents.map((c) => `paid:${c.id}`));
  });

  it("consent_events 기록 실패해도 결제 시작은 진행(billing-alert)", async () => {
    await declare("tok-adult", "adult_19_plus");
    vi.spyOn(h.consent, "insertEvents").mockRejectedValueOnce(new Error("db down"));
    const res = await startCheckout();
    expect(res.status).toBe(200);
    expect(consoleOutput.some((line) => line.includes("consent_record_failed"))).toBe(true);
  });
});
