/**
 * 선불 크레딧 C2 API 통합 테스트: createApp + 실제 라우터, 메모리 크레딧·주문 저장소(FakeCreditStore), 가짜 토스 일반결제, 고정 시계.
 * 실제 토스·Supabase 호출 없음.
 */
import { createCreditSweep } from "./creditCharging";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TossApiError, TossNetworkError } from "../../../infrastructure/payments/toss/tossClient";
import { kst } from "../../../test-support/billingFixtures";
import {
  createHarness,
  TEST_ADMIN_TOKEN,
  TEST_PAYMENT_CLIENT_KEY,
  TEST_PAYMENT_WEBHOOK_SECRET,
  TEST_WEB_ORIGIN,
  type Harness,
  type HarnessOptions,
} from "../../../test-support/billingPhase2Harness";
import { signTossWebhook } from "../../../test-support/tossWebhookSigner";

const getUserMock = vi.fn();

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ auth: { getUser: getUserMock } })),
}));

const { evaluateCreditPaymentConfig } = await import("./creditPaymentConfig");

let userSeq = 0;
let USERS: Record<string, string> = {};
let ADULT = "";
let MINOR = "";
let OTHER = "";
let ADMIN = "";

function nextUsers(): void {
  userSeq += 1;
  const n = String(userSeq).padStart(7, "0");
  USERS = {
    "tok-adult": `a${n}-0000-4000-8000-000000000001`,
    "tok-minor": `b${n}-0000-4000-8000-000000000002`,
    "tok-other": `c${n}-0000-4000-8000-000000000003`,
    "tok-admin": `e${n}-0000-4000-8000-000000000005`,
    "tok-new": `f${n}-0000-4000-8000-000000000006`,
  };
  ADULT = USERS["tok-adult"] ?? "";
  MINOR = USERS["tok-minor"] ?? "";
  OTHER = USERS["tok-other"] ?? "";
  ADMIN = USERS["tok-admin"] ?? "";
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const adminHeaders = () => ({ "X-Admin-Token": TEST_ADMIN_TOKEN, ...auth("tok-admin") });

const START = {
  packId: "credit_30000",
  agreeConditions: true,
  agreeTermsRefund: true,
  shownAmount: 30000,
  shownCredits: 320,
  shownCreditsPerProblem: 10,
  shownTermsVersion: "terms-v1.2",
  shownPricingVersion: "cpp10-wpc100",
};

let h: Harness;
let logs: string[];

function setup(options: HarnessOptions = { credits: {} }): void {
  h = createHarness({ adminUserIds: [ADMIN], ...options });
  const declared = kst("2026-12-20T10:00");
  h.store.addUser(ADULT, { trialEndsAt: kst("2026-11-27T10:00"), ageDeclaration: "adult_19_plus", ageDeclaredAt: declared });
  h.store.addUser(MINOR, { trialEndsAt: kst("2026-11-27T10:00"), ageDeclaration: "minor_under_19", ageDeclaredAt: declared });
  h.store.addUser(OTHER, { trialEndsAt: kst("2026-11-27T10:00"), ageDeclaration: "adult_19_plus", ageDeclaredAt: declared });
  h.store.addUser(ADMIN, { trialEndsAt: kst("2026-11-27T10:00") });
  h.store.addUser(USERS["tok-new"] ?? "", { trialEndsAt: kst("2026-11-27T10:00") });
  h.credits.toss.now = h.now;
}

beforeEach(() => {
  vi.restoreAllMocks();
  logs = [];
  for (const method of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logs.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
    });
  }
  nextUsers();
  getUserMock.mockReset();
  getUserMock.mockImplementation((token: string) => {
    const id = USERS[token];
    if (!id) return Promise.resolve({ data: { user: null }, error: { message: "invalid" } });
    return Promise.resolve({ data: { user: { id, created_at: kst("2026-11-20T10:00").toISOString(), user_metadata: {} } }, error: null });
  });
  setup();
});

const alerts = (kind: string) => logs.filter((l) => l.startsWith("[billing-alert]") && l.includes(`"kind":"${kind}"`));

async function start(token = "tok-adult", body: Record<string, unknown> = START) {
  return request(h.app).post("/api/billing/credits/checkout/start").set(auth(token)).send(body);
}

async function startOrder(token = "tok-adult"): Promise<{ orderId: string; amount: number }> {
  const res = await start(token);
  expect(res.status).toBe(200);
  return res.body as { orderId: string; amount: number };
}

async function confirm(orderId: string, amount = 30000, token = "tok-adult", paymentKey = `pk_${orderId}`) {
  return request(h.app).post("/api/billing/credits/checkout/confirm").set(auth(token)).send({ orderId, paymentKey, amount });
}

async function buy(token = "tok-adult"): Promise<string> {
  const { orderId } = await startOrder(token);
  const res = await confirm(orderId, 30000, token);
  expect(res.body.outcome).toBe("succeeded");
  return orderId;
}

describe("열림 조건(기본 닫힘)", () => {
  it("C2를 연결하지 않으면(운영 기본: 일반결제 키 없음) preview는 available:false, start·confirm은 403 credits_disabled, 토스 0회", async () => {
    setup({});
    const preview = await request(h.app).get("/api/billing/credits/checkout-preview").set(auth("tok-adult"));
    expect(preview.status).toBe(200);
    expect(preview.body).toEqual({ available: false });
    const res = await start();
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("credits_disabled");
    const c = await confirm(`cr_${"0".repeat(32)}`);
    expect(c.status).toBe(403);
    expect(h.credits.factoryCalls()).toBe(0);
  });

  it.each([
    ["credits_enabled=false", (x: Harness) => (x.credits.store.settings = { ...x.credits.store.settings, enabled: false })],
    ["credit_refund_notice 비어 있음", (x: Harness) => (x.credits.store.refundNotice = "  ")],
    ["credit_refund_notice 없음(C2 SQL 전)", (x: Harness) => (x.credits.store.refundNotice = null)],
  ])("%s → 닫힘", async (_name, close) => {
    close(h);
    expect((await request(h.app).get("/api/billing/credits/checkout-preview").set(auth("tok-adult"))).body).toEqual({ available: false });
    expect((await start()).body.error.code).toBe("credits_disabled");
    expect(h.credits.store.orders).toHaveLength(0);
  });

  it("약관 v1.2 시행 전(checkout_opens_at 없음) → 닫힘", async () => {
    setup({ credits: {}, checkoutSettings: null });
    expect((await start()).status).toBe(403);
  });

  it("일반결제 키 설정 오류 → 닫힘(start 403, 토스 0회)", async () => {
    setup({ credits: { paymentConfig: { ok: false, reason: "payment_keys_invalid" } } });
    expect((await start()).body.error.code).toBe("credits_disabled");
    expect(h.credits.factoryCalls()).toBe(0);
  });
});

describe("토스 심사 계정(CREDITS_REVIEW_USER_IDS, 테스트 키일 때만)", () => {
  function closeEverything(x: Harness): void {
    x.credits.store.settings = { ...x.credits.store.settings, enabled: false };
    x.credits.store.refundNotice = null;
  }
  const preview = (token: string) => request(h.app).get("/api/billing/credits/checkout-preview").set(auth(token));

  it("스위치·약관 시행 시각·환불 요약이 모두 없어도 심사 계정만 열리고 테스트 결제·지급까지 된다. 다른 회원은 닫힘", async () => {
    setup({ credits: { reviewUserIds: [ADULT] }, checkoutSettings: null });
    closeEverything(h);

    const opened = await preview("tok-adult");
    expect(opened.body.available).toBe(true);
    expect(opened.body.termsVersion).toBe("v1.2");
    expect(opened.body.creditRefundNotice).toContain("7일 안에");

    expect((await preview("tok-other")).body).toEqual({ available: false });
    expect((await start("tok-other")).body.error.code).toBe("credits_disabled");

    const res = await start("tok-adult", { ...START, shownTermsVersion: "v1.2" });
    expect(res.status).toBe(200);
    expect(res.body.clientKey).toBe(TEST_PAYMENT_CLIENT_KEY);
    const done = await confirm(res.body.orderId as string);
    expect(done.body.outcome).toBe("succeeded");
    expect(logs.some((l) => l.includes("심사 계정에 테스트 모드로 충전을 엽니다"))).toBe(true);
  });

  it("심사 계정에는 '무료 기간에는 차감되지 않아요' 안내를 보내지 않는다(심사 계정은 실제로 차감된다). 일반 체험 회원에게는 그대로", async () => {
    const trialing = "d0000000-0000-4000-8000-0000000000aa";
    USERS["tok-trial"] = trialing;
    const addTrialing = () =>
      h.store.addUser(trialing, { trialEndsAt: kst("2027-02-10T10:00"), ageDeclaration: "adult_19_plus", ageDeclaredAt: kst("2026-12-20T10:00") });

    setup();
    addTrialing();
    const member = await preview("tok-trial");
    expect(member.body.available).toBe(true);
    expect(member.body.noChargeNotice).toEqual(expect.stringContaining("차감"));

    setup({ credits: { reviewUserIds: [trialing] }, checkoutSettings: null });
    closeEverything(h);
    addTrialing();
    const reviewer = await preview("tok-trial");
    expect(reviewer.body.available).toBe(true);
    expect(reviewer.body.noChargeNotice).toBeNull();
  });

  it("라이브 키면 심사 목록을 무시하고 닫힌다", async () => {
    const live = evaluateCreditPaymentConfig({
      secretKey: "live_sk_FAKElive0000000001",
      clientKey: "live_ck_FAKElive0000000001",
      billingSecretKey: "",
      liveKeysAllowed: true,
      webOrigin: TEST_WEB_ORIGIN,
      nodeEnv: "test",
    });
    expect(live.ok).toBe(true);
    setup({ credits: { paymentConfig: live, reviewUserIds: [ADULT] }, checkoutSettings: null });
    closeEverything(h);
    expect((await preview("tok-adult")).body).toEqual({ available: false });
    expect((await start("tok-adult")).body.error.code).toBe("credits_disabled");
    expect(h.credits.factoryCalls()).toBe(0);
  });

  it("구독 판매가 닫혀 있어도 심사 계정은 충전용 나이 신고(POST /billing/credits/age-declaration)를 할 수 있다. 구독용은 403", async () => {
    setup({ credits: { reviewUserIds: [USERS["tok-new"] ?? ""] }, checkoutSettings: null });
    closeEverything(h);
    const declare = (token: string, declaration: string) =>
      request(h.app).post("/api/billing/credits/age-declaration").set(auth(token)).send({ declaration });

    const subscriptionRoute = await request(h.app).post("/api/billing/age-declaration").set(auth("tok-new")).send({ declaration: "adult_19_plus" });
    expect(subscriptionRoute.status).toBe(403);

    expect((await preview("tok-new")).body.blocker).toBe("age_declaration_required");
    const res = await declare("tok-new", "adult_19_plus");
    expect(res.status).toBe(200);
    expect(res.body.declaration).toBe("adult_19_plus");
    expect((await preview("tok-new")).body.blocker).toBeNull();

    // 충전이 닫힌 회원은 신고도 403 credits_disabled, 잘못된 값은 400.
    const closed = await declare("tok-other", "adult_19_plus");
    expect(closed.status).toBe(403);
    expect(closed.body.error.code).toBe("credits_disabled");
    expect((await declare("tok-new", "child")).status).toBe(400);
  });

  it("충전용 나이 신고도 미성년 → 성인 재신고는 409", async () => {
    setup({ credits: { reviewUserIds: [MINOR] } });
    const res = await request(h.app).post("/api/billing/credits/age-declaration").set(auth("tok-minor")).send({ declaration: "adult_19_plus" });
    expect(res.status).toBe(409);
  });

  it("정상으로 열려 있으면 심사 계정도 DB 값(약관 버전) 그대로 쓴다", async () => {
    setup({ credits: { reviewUserIds: [ADULT] } });
    expect((await preview("tok-adult")).body.termsVersion).toBe("terms-v1.2");
    expect(logs.some((l) => l.includes("심사 계정에 테스트 모드로"))).toBe(false);
  });
});

describe("일반결제 키 판정", () => {
  const base = { billingSecretKey: "", liveKeysAllowed: false, webOrigin: TEST_WEB_ORIGIN, nodeEnv: "test" };
  it.each([
    [{ secretKey: "", clientKey: "" }, "payment_keys_missing"],
    [{ secretKey: "test_gsk_abc", clientKey: "test_gck_abc" }, "payment_keys_invalid"],
    [{ secretKey: "test_ck_abc", clientKey: "test_sk_abc" }, "payment_keys_invalid"],
    [{ secretKey: "test_sk_abc", clientKey: "live_ck_abc" }, "payment_mode_mismatch"],
    [{ secretKey: "live_sk_abc", clientKey: "live_ck_abc" }, "live_keys_not_allowed"],
    [{ secretKey: "test_sk_abc", clientKey: "test_ck_abc", billingSecretKey: "live_sk_xyz" }, "payment_mode_mismatch"],
    [{ secretKey: "test_sk_abc", clientKey: "test_ck_abc", webOrigin: "not a url" }, "web_origin_invalid"],
  ])("%o → %s", (input, reason) => {
    expect(evaluateCreditPaymentConfig({ ...base, ...input })).toEqual({ ok: false, reason });
  });

  it("정상 test 키 → 열림(키 값은 config에만)", () => {
    const result = evaluateCreditPaymentConfig({ ...base, secretKey: "test_sk_abc", clientKey: "test_ck_abc" });
    expect(result).toEqual({ ok: true, config: { mode: "test", secretKey: "test_sk_abc", clientKey: "test_ck_abc", webOrigin: TEST_WEB_ORIGIN } });
  });
});

describe("checkout-preview", () => {
  it("서버 값만: 잔액·충전권(문제 수)·고지·버전, 만료 회원은 미차감 안내 없음", async () => {
    const res = await request(h.app).get("/api/billing/credits/checkout-preview").set(auth("tok-adult"));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      available: true,
      blocker: null,
      ageDeclaration: "adult_19_plus",
      balance: { balance: 0, paidBalance: 0, bonusBalance: 0, problems: 0 },
      creditsPerProblem: 10,
      wonPerCredit: 100,
      creditRefundNotice: "충전 크레딧 환불 요약(테스트)",
      refundPolicyUrl: "https://pocketq.test/refund",
      noChargeNotice: null,
      termsVersion: "terms-v1.2",
      refundPolicyVersion: "refund-v1",
      pricingVersion: "cpp10-wpc100",
    });
    expect(res.body.packs[1]).toEqual({ id: "credit_30000", name: "충전권 30,000원", amount: 30000, credits: 300, bonusCredits: 20, totalCredits: 320, problems: 32 });
    expect(res.body.notices.length).toBeGreaterThan(0);
  });

  it("잔액 문제 수도 서버 값: floor(balance / creditsPerProblem) (D-W2)", async () => {
    await buy();
    const res = await request(h.app).get("/api/billing/credits/checkout-preview").set(auth("tok-adult"));
    expect(res.body.balance).toEqual({ balance: 320, paidBalance: 300, bonusBalance: 20, problems: 32 });
  });

  it("blocker: 미신고 → age_declaration_required, 미성년(본인확인 전) → guardian_verification_unavailable, 승인 중 주문 → credit_payment_in_progress", async () => {
    h.setMinorPaymentOpen(false);
    const preview = (token: string) => request(h.app).get("/api/billing/credits/checkout-preview").set(auth(token));
    expect((await preview("tok-new")).body.blocker).toBe("age_declaration_required");
    expect((await preview("tok-minor")).body.blocker).toBe("guardian_verification_unavailable");
    const { orderId } = await startOrder();
    h.credits.store.patchOrder(orderId, { status: "unknown" });
    expect((await preview("tok-adult")).body.blocker).toBe("credit_payment_in_progress");
  });
});

describe("checkout/start", () => {
  it("성공: 주문(cr_ + 32hex, 금액·크레딧은 충전권 값), 응답 URL·키, 동의 이력 credit_purchase 1건", async () => {
    const res = await start();
    expect(res.status).toBe(200);
    const body = res.body as Record<string, string>;
    expect(body["orderId"]).toMatch(/^cr_[0-9a-f]{32}$/);
    expect(res.body).toMatchObject({
      amount: 30000,
      orderName: "수풀잉 충전권 30,000원",
      clientKey: TEST_PAYMENT_CLIENT_KEY,
      successUrl: `${TEST_WEB_ORIGIN}/billing/credits/success`,
      failUrl: `${TEST_WEB_ORIGIN}/billing/credits/fail?creditOrderId=${body["orderId"]}`,
    });
    expect(typeof body["customerKey"]).toBe("string");
    const order = h.credits.store.orders[0];
    expect(order).toMatchObject({ amount: 30000, paidCredits: 300, bonusCredits: 20, status: "pending", idempotencyKey: `cf_${body["orderId"]}` });
    const consents = h.consent.events.filter((e) => e.consentType === "credit_purchase");
    expect(consents).toHaveLength(1);
    expect(consents[0]).toMatchObject({ subjectUserId: ADULT, action: "agree", linkedOrderId: body["orderId"], documentVersion: "terms-v1.2" });
    expect(h.credits.factoryCalls()).toBe(0);
  });

  it("없는 충전권 404 · 미신고 409 · 미성년 403(같은 오류·이유)", async () => {
    expect((await start("tok-adult", { ...START, packId: "nope" })).body.error.code).toBe("credit_pack_not_found");
    const undeclared = await start("tok-new");
    expect(undeclared.status).toBe(409);
    expect(undeclared.body.error.code).toBe("age_declaration_required");
    h.setMinorPaymentOpen(false);
    const minor = await start("tok-minor");
    expect(minor.status).toBe(403);
    expect(minor.body.error).toMatchObject({ code: "guardian_consent_required", details: { reason: "guardian_verification_unavailable" } });
    // 정책이 열려도 이 충전권의 보호자 동의가 없으면 403이다(전체 흐름은 creditGuardianConsent.routes.test.ts).
    h.setMinorPaymentOpen(true);
    const stillBlocked = await start("tok-minor");
    expect(stillBlocked.status).toBe(403);
    expect(stillBlocked.body.error.code).toBe("guardian_consent_required");
    expect(h.credits.store.orders).toHaveLength(0);
  });

  it.each([
    ["shownAmount", { shownAmount: 29000 }],
    ["shownCredits", { shownCredits: 300 }],
    ["shownCreditsPerProblem", { shownCreditsPerProblem: 5 }],
    ["shownTermsVersion", { shownTermsVersion: "terms-v1.1" }],
    ["shownPricingVersion", { shownPricingVersion: "cpp5-wpc100" }],
  ])("보여 준 값(%s)이 다르면 409 credit_conditions_changed + 지금 값, 주문 없음", async (_field, patch) => {
    const res = await start("tok-adult", { ...START, ...patch });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: "credit_conditions_changed",
      details: { packId: "credit_30000", amount: 30000, credits: 320, creditsPerProblem: 10, termsVersion: "terms-v1.2", pricingVersion: "cpp10-wpc100" },
    });
    expect(h.credits.store.orders).toHaveLength(0);
  });

  it("차감액이 바뀌면(설정 변경) 예전 화면 값으로는 결제할 수 없다", async () => {
    h.credits.store.settings = { ...h.credits.store.settings, creditsPerProblem: 15 };
    expect((await start()).body.error.code).toBe("credit_conditions_changed");
  });

  it("동의 체크 없으면 400", async () => {
    expect((await start("tok-adult", { ...START, agreeConditions: false })).status).toBe(400);
  });

  it("새 start는 이전 pending을 닫는다(SUPERSEDED), 승인 중 주문이 있으면 409 conflict", async () => {
    const first = await startOrder();
    const second = await startOrder();
    expect(h.credits.store.orders.find((o) => o.orderId === first.orderId)).toMatchObject({ status: "expired", failureCode: "SUPERSEDED" });
    h.credits.store.patchOrder(second.orderId, { status: "confirming" });
    const res = await start();
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: "conflict", details: { reason: "credit_payment_in_progress" } });
  });
});

describe("checkout/confirm", () => {
  it("성공: 토스 승인 1회(Idempotency-Key cf_), 크레딧 지급 1회, 결과·잔액", async () => {
    const { orderId } = await startOrder();
    const res = await confirm(orderId);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      outcome: "succeeded",
      order: { orderId, amount: 30000, credits: 300, bonusCredits: 20 },
      balance: { balance: 320, paidBalance: 300, bonusBalance: 20 },
    });
    expect(h.credits.toss.confirmCalls).toEqual([{ paymentKey: `pk_${orderId}`, orderId, amount: 30000, idempotencyKey: `cf_${orderId}` }]);
    expect(h.credits.store.ledger.filter((e) => e.entryType === "grant")).toHaveLength(1);
  });

  it("멱등: 같은 주문 재승인은 저장 결과(토스 재호출·재지급 없음)", async () => {
    const orderId = await buy();
    const again = await confirm(orderId);
    expect(again.body.outcome).toBe("succeeded");
    expect(h.credits.toss.confirmCalls).toHaveLength(1);
    expect(h.credits.store.balanceOf(ADULT)).toBe(320);
  });

  it("동시 승인 5건 → 토스 승인 1회, 지급 1회", async () => {
    const { orderId } = await startOrder();
    let release: () => void = () => undefined;
    h.credits.toss.confirmPlan.push({ type: "hang", release: new Promise<void>((resolve) => (release = resolve)) });
    const pending = Array.from({ length: 5 }, () => confirm(orderId));
    setTimeout(() => release(), 20);
    const results = await Promise.all(pending);
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(results.some((r) => r.body.outcome === "succeeded")).toBe(true);
    expect(h.credits.toss.confirmCalls).toHaveLength(1);
    expect(h.credits.store.ledger.filter((e) => e.entryType === "grant")).toHaveLength(1);
    expect(h.credits.store.balanceOf(ADULT)).toBe(320);
  });

  it("금액 불일치 → 400 credit_amount_mismatch, 토스 호출 없음", async () => {
    const { orderId } = await startOrder();
    const res = await confirm(orderId, 100);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("credit_amount_mismatch");
    expect(h.credits.toss.confirmCalls).toHaveLength(0);
    expect(h.credits.factoryCalls()).toBe(0);
  });

  it("다른 회원 주문 404 · 실패한 주문 409 credit_order_not_payable", async () => {
    const { orderId } = await startOrder();
    expect((await confirm(orderId, 30000, "tok-other")).status).toBe(404);
    h.credits.store.patchOrder(orderId, { status: "failed" });
    const res = await confirm(orderId);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("credit_order_not_payable");
  });

  it("토스 확정 거절(카드 거절) → payment_failed, 주문 failed, 지급 없음", async () => {
    const { orderId } = await startOrder();
    h.credits.toss.confirmPlan.push({ type: "error", error: new TossApiError(400, "REJECT_CARD_COMPANY", "카드사 거절") });
    const res = await confirm(orderId);
    expect(res.body).toEqual({ outcome: "payment_failed", failure: { code: "REJECT_CARD_COMPANY", message: "카드사 거절" } });
    expect(h.credits.store.orders[0]?.status).toBe("failed");
    expect(h.credits.store.balanceOf(ADULT)).toBe(0);
  });

  it("NOT_FOUND_PAYMENT_SESSION(승인 시간 초과) → payment_failed", async () => {
    const { orderId } = await startOrder();
    h.credits.toss.confirmPlan.push({ type: "error", error: new TossApiError(404, "NOT_FOUND_PAYMENT_SESSION", "결제 시간 만료") });
    expect((await confirm(orderId)).body.outcome).toBe("payment_failed");
  });

  it("응답 유실(타임아웃)인데 토스는 승인함 → unknown, 조회로 확인해 지급(재승인 없음)", async () => {
    const { orderId } = await startOrder();
    h.credits.toss.confirmPlan.push({ type: "error", error: new TossNetworkError("timeout", "timeout"), approveAnyway: true });
    const res = await confirm(orderId);
    expect(res.body.outcome).toBe("succeeded");
    expect(h.credits.toss.confirmCalls).toHaveLength(1);
    expect(h.credits.store.balanceOf(ADULT)).toBe(320);
  });

  it("응답 유실 + 조회도 아직 없음 → processing, unknown으로 남고 다시 confirm해도 재승인하지 않는다", async () => {
    const { orderId } = await startOrder();
    h.credits.toss.confirmPlan.push({ type: "error", error: new TossApiError(500, "FAILED_INTERNAL_SYSTEM_PROCESSING", "5xx") });
    expect((await confirm(orderId)).body).toEqual({ outcome: "processing" });
    expect(h.credits.store.orders[0]?.status).toBe("unknown");
    expect((await confirm(orderId)).body).toEqual({ outcome: "processing" });
    expect(h.credits.toss.confirmCalls).toHaveLength(1);
  });

  it("토스 키 오류(401) → 502 billing_provider_error, 주문 failed", async () => {
    const { orderId } = await startOrder();
    h.credits.toss.confirmPlan.push({ type: "error", error: new TossApiError(401, "UNAUTHORIZED_KEY", "bad key") });
    const res = await confirm(orderId);
    expect(res.status).toBe(502);
    expect(h.credits.store.orders[0]?.status).toBe("failed");
  });

  it("토스 승인 금액이 주문과 다르면 지급하지 않고 amount_mismatch 알림", async () => {
    const { orderId } = await startOrder();
    h.credits.toss.confirmPlan.push({ type: "done", totalAmount: 100 });
    const res = await confirm(orderId);
    expect(res.body.outcome).toBe("processing");
    expect(h.credits.store.balanceOf(ADULT)).toBe(0);
    expect(alerts("amount_mismatch").length).toBeGreaterThan(0);
  });

  it("승인 단계에서 미성년이면 403(토스 호출 없음)", async () => {
    const { orderId } = await startOrder();
    h.store.addUser(ADULT, { ageDeclaration: "minor_under_19", ageDeclaredAt: kst("2026-12-20T10:00") });
    expect((await confirm(orderId)).status).toBe(403);
    expect(h.credits.toss.confirmCalls).toHaveLength(0);
  });
});

describe("checkout/abort·주문 조회", () => {
  it("abort: pending → failed, 다시 불러도 같은 결과(멱등), 다른 회원 404, orderId 불일치 400", async () => {
    const { orderId } = await startOrder();
    const abort = (body: Record<string, unknown>, token = "tok-adult") => request(h.app).post("/api/billing/credits/checkout/abort").set(auth(token)).send(body);
    expect((await abort({ creditOrderId: orderId, orderId: `cr_${"1".repeat(32)}` })).status).toBe(400);
    expect((await abort({ creditOrderId: orderId }, "tok-other")).status).toBe(404);
    const first = await abort({ creditOrderId: orderId, code: "PAY_PROCESS_CANCELED", message: "사용자 취소" });
    expect(first.body).toEqual({ orderId, status: "failed" });
    const second = await abort({ creditOrderId: orderId });
    expect(second.body).toEqual({ orderId, status: "failed" });
    expect(h.credits.store.orders[0]).toMatchObject({ failureCode: "PAY_PROCESS_CANCELED" });
  });

  it("abort는 승인 중·지급된 주문을 건드리지 않는다", async () => {
    const orderId = await buy();
    const res = await request(h.app).post("/api/billing/credits/checkout/abort").set(auth("tok-adult")).send({ creditOrderId: orderId });
    expect(res.body).toEqual({ orderId, status: "paid" });
  });

  it("GET orders/:orderId: 지급된 주문은 succeeded + 잔액, unknown은 조회로 정리", async () => {
    const orderId = await buy();
    const res = await request(h.app).get(`/api/billing/credits/orders/${orderId}`).set(auth("tok-adult"));
    expect(res.body).toEqual({ orderId, status: "paid", amount: 30000, credits: 300, bonusCredits: 20, outcome: "succeeded", balance: { balance: 320, paidBalance: 300, bonusBalance: 20 } });
    const other = await startOrder("tok-other");
    h.credits.store.patchOrder(other.orderId, { status: "unknown", paymentKey: "pk_other", confirmStartedAt: h.now() });
    h.credits.toss.approve(other.orderId, "pk_other", 30000);
    const settled = await request(h.app).get(`/api/billing/credits/orders/${other.orderId}`).set(auth("tok-other"));
    expect(settled.body).toMatchObject({ status: "paid", outcome: "succeeded" });
    expect((await request(h.app).get(`/api/billing/credits/orders/${orderId}`).set(auth("tok-other"))).status).toBe(404);
  });
});

describe("차감 순서(FIFO, 충전 거래 단위)", () => {
  it("먼저 충전한 거래의 유상 → 그 거래 보너스 → 다음 거래", async () => {
    await buy();
    h.setNow(new Date(h.now().getTime() + 60_000));
    await buy();
    const [first, second] = h.credits.store.orders;
    if (!first || !second) throw new Error("orders");
    const take = (credits: number, key: string) =>
      h.credits.store.hold({ userId: ADULT, chargeKey: key, credits, problemId: key, route: "solve", ttlSeconds: 600 });
    await take(305, "a");
    const lotsOf = (id: string) => h.credits.store.orderLots(id).map((l) => [l.kind, l.remaining]);
    expect(lotsOf(first.id)).toEqual([["paid", 0], ["bonus", 15]]);
    expect(lotsOf(second.id)).toEqual([["paid", 300], ["bonus", 20]]);
    await take(20, "b");
    expect(lotsOf(first.id)).toEqual([["paid", 0], ["bonus", 0]]);
    expect(lotsOf(second.id)).toEqual([["paid", 295], ["bonus", 20]]);
  });
});

describe("이용 기간 1년: 지급 lot 만료일·tick 소멸·차감 전 소멸", () => {
  const YEAR_MS = 366 * 24 * 60 * 60_000;

  it("충전 lot에 결제 승인 시각 + 1년이 들어가고, 1년 뒤 정리(10분 tick의 credit_sweep)가 남은 크레딧을 소멸시킨다(원장 expire, 잔액 0)", async () => {
    await buy();
    expect(h.credits.store.balanceOf(ADULT)).toBe(320);
    const lots = h.credits.store.lots.filter((l) => l.userId === ADULT);
    expect(lots).toHaveLength(2);
    for (const lot of lots) expect(lot.expiresAt).not.toBeNull();

    // 하네스는 운영 tick의 credit_sweep 단계를 연결하지 않는다 — 같은 함수(createCreditSweep)를 직접 부른다.
    const sweep = () => createCreditSweep(h.credits.store).sweep();
    h.setNow(new Date(h.now().getTime() + 364 * 24 * 60 * 60_000));
    await sweep();
    expect(h.credits.store.balanceOf(ADULT)).toBe(320);

    h.setNow(new Date(h.now().getTime() + 2 * 24 * 60 * 60_000));
    await sweep();
    expect(h.credits.store.balanceOf(ADULT)).toBe(0);
    const expired = h.credits.store.ledger.filter((e) => e.userId === ADULT && e.entryType === "expire");
    expect(expired.map((e) => e.delta).sort()).toEqual([-20, -300]);
  });

  it("tick 전이라도 차감할 때 만료분을 먼저 빼서 잔액 부족으로 판정한다(lot 부족 예외 없음)", async () => {
    await buy();
    h.setNow(new Date(h.now().getTime() + YEAR_MS));
    const held = await h.credits.store.hold({ userId: ADULT, chargeKey: "p-1", credits: 10, problemId: "p-1", route: "solve", ttlSeconds: 1800 });
    expect(held).toEqual({ outcome: "insufficient", balance: 0 });
    expect(h.credits.store.ledger.some((e) => e.entryType === "expire")).toBe(true);
  });
});

describe("tick: 충전 주문 정리", () => {
  async function tick() {
    const res = await h.deps.jobs.run("all");
    return res.creditOrders;
  }

  it("unknown 주문: 조회로 지급 / pending 30분 경과: 결제 없으면 expired, 승인돼 있으면 지급", async () => {
    const a = await startOrder("tok-adult");
    h.credits.toss.confirmPlan.push({ type: "error", error: new TossNetworkError("timeout", "t") });
    await confirm(a.orderId);
    const b = await startOrder("tok-other");
    h.credits.toss.approve(a.orderId, `pk_${a.orderId}`, 30000);
    h.setNow(new Date(h.now().getTime() + 31 * 60_000));
    const result = await tick();
    expect(result).toMatchObject({ resolved: 1, expired: 1 });
    expect(h.credits.store.orders.find((o) => o.orderId === a.orderId)?.status).toBe("paid");
    expect(h.credits.store.orders.find((o) => o.orderId === b.orderId)?.status).toBe("expired");
    expect(h.credits.toss.confirmCalls).toHaveLength(1);
  });

  it("pending인데 토스가 승인해 둔 주문(30분 경과) → 지급", async () => {
    const { orderId } = await startOrder();
    h.credits.toss.approve(orderId, "pk_late", 30000);
    h.setNow(new Date(h.now().getTime() + 31 * 60_000));
    await tick();
    expect(h.credits.store.orders[0]?.status).toBe("paid");
    expect(h.credits.store.balanceOf(ADULT)).toBe(320);
  });

  it("30분 전 pending은 그대로", async () => {
    await startOrder();
    h.setNow(new Date(h.now().getTime() + 10 * 60_000));
    await tick();
    expect(h.credits.store.orders[0]?.status).toBe("pending");
  });

  it("멈춘 confirming(2분+) → unknown → 조회, 결제 없음이 30분 넘으면 failed", async () => {
    const { orderId } = await startOrder();
    h.credits.store.patchOrder(orderId, { status: "confirming", paymentKey: "pk_x", confirmStartedAt: h.now(), updatedAt: h.now() });
    h.setNow(new Date(h.now().getTime() + 3 * 60_000));
    await tick();
    expect(h.credits.store.orders[0]?.status).toBe("unknown");
    h.setNow(new Date(h.now().getTime() + 31 * 60_000));
    await tick();
    expect(h.credits.store.orders[0]?.status).toBe("failed");
  });

  it("C2를 연결하지 않으면 tick 응답에 creditOrders 키가 없다(Basic 응답 불변)", async () => {
    setup({});
    const res = await h.deps.jobs.run("all");
    expect("creditOrders" in res).toBe(false);
  });
});

describe("관리자: 조정·환불", () => {
  const adjust = (body: Record<string, unknown>, headers = adminHeaders()) => request(h.app).post("/admin/billing/credits/adjust").set(headers).send(body);
  const quote = (body: Record<string, unknown>) => request(h.app).post("/admin/billing/credits/refund-quote").set(adminHeaders()).send(body);
  const refund = (body: Record<string, unknown>) => request(h.app).post("/admin/billing/credits/refund").set(adminHeaders()).send(body);

  it("3중 인증: 토큰 틀림·관리자 아님 401/403, 통과하면 지급·멱등·부족 409", async () => {
    const body = { userId: ADULT, delta: 50, kind: "bonus", reason: "보상", idempotencyKey: "adj-key-0001" };
    expect((await adjust(body, { "X-Admin-Token": "wrong", ...auth("tok-admin") })).status).toBe(401);
    const notAdmin = await adjust(body, { "X-Admin-Token": TEST_ADMIN_TOKEN, ...auth("tok-adult") });
    expect([401, 403]).toContain(notAdmin.status);
    expect((await adjust(body)).body).toEqual({ result: "applied", balance: 50 });
    expect((await adjust(body)).body).toEqual({ result: "duplicate", balance: 50 });
    const short = await adjust({ ...body, delta: -100, idempotencyKey: "adj-key-0002" });
    expect(short.status).toBe(409);
    expect(short.body.error.code).toBe("credit_adjust_insufficient");
    expect(logs.some((l) => l.startsWith("[billing-admin]") && l.includes("credit_adjust"))).toBe(true);
  });

  it("refund-quote: 7일 철회 경계(충전일 다음 날부터 7일째 23:59:59 KST)", async () => {
    const orderId = await buy(); // 2027-01-10 14:00 KST 결제
    h.setNow(kst("2027-01-19T10:00"));
    const inside = await quote({ orderId, kind: "withdrawal_7d", requestedAt: "2027-01-17T23:59:59+09:00" });
    expect(inside.body).toMatchObject({ allowed: true, amount: 30000, reclaim: { paidCredits: 300, bonusCredits: 20 }, fee: 0 });
    expect(inside.body.basis.withdrawalDeadline).toBe("2027-01-17T23:59:59+09:00");
    const outside = await quote({ orderId, kind: "withdrawal_7d", requestedAt: "2027-01-18T00:00:00+09:00" });
    expect(outside.body).toMatchObject({ allowed: false, reason: "withdrawal_period_over", amount: 0 });
  });

  it("refund-quote: 쓴 주문은 withdrawal_7d 불가(credits_used), paid_balance는 남은 유상 × 단가 + 그 주문 보너스 회수", async () => {
    const orderId = await buy();
    await h.credits.store.hold({ userId: ADULT, chargeKey: "p1", credits: 10, problemId: "p1", route: "solve", ttlSeconds: 600 });
    const held = await quote({ orderId, kind: "paid_balance" });
    expect(held.body).toMatchObject({ allowed: false, reason: "hold_active" });
    await h.credits.store.commit(h.credits.store.charges[0]?.id ?? "");
    expect((await quote({ orderId, kind: "withdrawal_7d" })).body).toMatchObject({ allowed: false, reason: "credits_used" });
    const paid = await quote({ orderId, kind: "paid_balance" });
    expect(paid.body).toMatchObject({
      allowed: true,
      amount: 29000,
      basis: { orderAmount: 30000, refundedAmount: 0, remainingPaidCredits: 290, remainingBonusCredits: 20, wonPerCredit: 100 },
      reclaim: { paidCredits: 290, bonusCredits: 20 },
    });
    const claim = await quote({ orderId, kind: "claim" });
    expect(claim.body).toMatchObject({ allowed: true, amount: null, reclaim: { paidCredits: 290, bonusCredits: 20 } });
  });

  it("refund withdrawal_7d: 토스 전액 취소(cancelAmount 없음, 토스 키 = 서버 값 crf_{refundId}), 크레딧 회수, 주문 canceled, 같은 키 재요청은 같은 결과", async () => {
    const orderId = await buy();
    const body = { orderId, kind: "withdrawal_7d", requestedAt: h.now().toISOString(), expectedAmount: 30000, reason: "7일 철회", idempotencyKey: "refund-key-0001" };
    const res = await refund(body);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "done", refundedAmount: 30000, reclaimed: { paidCredits: 300, bonusCredits: 20 }, orderStatus: "canceled" });
    expect(h.credits.toss.cancelCalls).toEqual([{ paymentKey: `pk_${orderId}`, input: { cancelReason: "크레딧 충전 환불", idempotencyKey: `crf_${String(res.body.refundId)}` } }]);
    expect(h.credits.store.balanceOf(ADULT)).toBe(0);
    expect(h.credits.store.ledger.map((e) => e.entryType)).toEqual(["grant", "refund_hold", "refund"]);
    const again = await refund(body);
    expect(again.body).toMatchObject({ status: "done", refundId: res.body.refundId });
    expect(h.credits.toss.cancelCalls).toHaveLength(1);
  });

  it("refund paid_balance: 부분 취소(cancelAmount), partial_canceled, 견적이 바뀌면 409 credit_refund_quote_changed", async () => {
    const orderId = await buy();
    await h.credits.store.hold({ userId: ADULT, chargeKey: "p1", credits: 10, problemId: "p1", route: "solve", ttlSeconds: 600 });
    await h.credits.store.commit(h.credits.store.charges[0]?.id ?? "");
    const base = { orderId, kind: "paid_balance", requestedAt: h.now().toISOString(), reason: "남은 유상 환불", idempotencyKey: "refund-key-0002" };
    const changed = await refund({ ...base, expectedAmount: 30000 });
    expect(changed.status).toBe(409);
    expect(changed.body.error.code).toBe("credit_refund_quote_changed");
    expect(changed.body.error.details.quote.amount).toBe(29000);
    const res = await refund({ ...base, expectedAmount: 29000 });
    expect(res.body).toMatchObject({ status: "done", refundedAmount: 29000, reclaimed: { paidCredits: 290, bonusCredits: 20 }, orderStatus: "partial_canceled" });
    expect(h.credits.toss.cancelCalls[0]?.input.cancelAmount).toBe(29000);
  });

  it("refund claim: 관리자 금액·회수, 초과는 409 credit_refund_exceeds, expectedAmount 없으면 400(withdrawal)", async () => {
    const orderId = await buy();
    const base = { orderId, kind: "claim", requestedAt: h.now().toISOString(), reason: "보호자 미동의", idempotencyKey: "refund-key-0003" };
    expect((await refund({ ...base, amount: 40000 })).body.error.code).toBe("credit_refund_exceeds");
    expect((await refund({ ...base, amount: 1000, reclaim: { paidCredits: 400, bonusCredits: 0 } })).body.error.code).toBe("credit_refund_exceeds");
    const res = await refund({ ...base, amount: 1000, reclaim: { paidCredits: 10, bonusCredits: 0 } });
    expect(res.body).toMatchObject({ status: "done", refundedAmount: 1000, reclaimed: { paidCredits: 10, bonusCredits: 0 } });
    expect(h.credits.store.balanceOf(ADULT)).toBe(310);
    const missing = await refund({ orderId, kind: "withdrawal_7d", requestedAt: h.now().toISOString(), reason: "x", idempotencyKey: "refund-key-0004" });
    expect(missing.status).toBe(400);
  });

  it("requestedAt은 충전 뒤·지금 전이어야 한다(400 validation_error)", async () => {
    const orderId = await buy();
    const base = { orderId, kind: "withdrawal_7d", expectedAmount: 30000, reason: "x", idempotencyKey: "refund-key-0005" };
    const future = await refund({ ...base, requestedAt: new Date(h.now().getTime() + 60_000).toISOString() });
    expect(future.status).toBe(400);
    expect(future.body.error.code).toBe("validation_error");
    expect((await refund({ ...base, requestedAt: kst("2027-01-01T00:00").toISOString() })).status).toBe(400);
  });

  it("없는 주문 404, 지급 안 된 주문 409 conflict, 차감 예약 중 409 credit_hold_active, 조건 불충족 409 credit_refund_not_allowed", async () => {
    const missing = await refund({ orderId: `cr_${"a".repeat(32)}`, kind: "claim", amount: 1, requestedAt: h.now().toISOString(), reason: "x", idempotencyKey: "refund-key-0006" });
    expect(missing.status).toBe(404);
    const pending = await startOrder("tok-other");
    const notPaid = await refund({ orderId: pending.orderId, kind: "claim", amount: 1, requestedAt: h.now().toISOString(), reason: "x", idempotencyKey: "refund-key-0007" });
    expect(notPaid.status).toBe(409);
    expect(notPaid.body.error.code).toBe("conflict");
    const orderId = await buy();
    await h.credits.store.hold({ userId: ADULT, chargeKey: "p1", credits: 10, problemId: "p1", route: "solve", ttlSeconds: 600 });
    const held = await refund({ orderId, kind: "paid_balance", expectedAmount: 30000, requestedAt: h.now().toISOString(), reason: "x", idempotencyKey: "refund-key-0008" });
    expect(held.body.error.code).toBe("credit_hold_active");
    await h.credits.store.commit(h.credits.store.charges[0]?.id ?? "");
    const used = await refund({ orderId, kind: "withdrawal_7d", expectedAmount: 30000, requestedAt: h.now().toISOString(), reason: "x", idempotencyKey: "refund-key-0009" });
    expect(used.body.error).toMatchObject({ code: "credit_refund_not_allowed", details: { reason: "credits_used" } });
  });

  it("토스가 취소를 거절 → 200 failed + details.code, 회수한 크레딧 복구(refund_release), 알림", async () => {
    const orderId = await buy();
    h.credits.toss.cancelErrors.push(new TossApiError(400, "NOT_CANCELABLE_PAYMENT", "취소 불가"));
    const res = await refund({ orderId, kind: "withdrawal_7d", expectedAmount: 30000, requestedAt: h.now().toISOString(), reason: "x", idempotencyKey: "refund-key-0010" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "failed", refundedAmount: 0, details: { code: "NOT_CANCELABLE_PAYMENT" }, orderStatus: "paid" });
    expect(h.credits.store.balanceOf(ADULT)).toBe(320);
    expect(h.credits.store.ledger.map((e) => e.entryType)).toEqual(["grant", "refund_hold", "refund_release"]);
    expect(alerts("credit_refund_failed")).toHaveLength(1);
  });

  it("취소 응답 유실 → unknown(크레딧은 묶인 채), tick이 같은 키로 다시 보내 done", async () => {
    const orderId = await buy();
    h.credits.toss.cancelErrors.push(new TossNetworkError("timeout", "t"));
    const res = await refund({ orderId, kind: "withdrawal_7d", expectedAmount: 30000, requestedAt: h.now().toISOString(), reason: "x", idempotencyKey: "refund-key-0011" });
    expect(res.body).toMatchObject({ status: "unknown", refundedAmount: 0, reclaimed: { paidCredits: 300, bonusCredits: 20 } });
    expect(h.credits.store.balanceOf(ADULT)).toBe(0);
    // 같은 주문의 새 환불은 진행 중이라 막힌다.
    const dup = await refund({ orderId, kind: "claim", amount: 1, requestedAt: h.now().toISOString(), reason: "x", idempotencyKey: "refund-key-0012" });
    expect(dup.body.error.code).toBe("refund_in_progress");
    h.setNow(new Date(h.now().getTime() + 3 * 60_000));
    const tick = await h.deps.jobs.run("all");
    expect(tick.creditOrders?.refundsRetried).toBe(1);
    const key = `crf_${String(res.body.refundId)}`;
    expect(h.credits.toss.cancelCalls.map((c) => c.input.idempotencyKey)).toEqual([key, key]);
    expect(h.credits.store.refunds[0]?.status).toBe("done");
    expect(h.credits.store.orders.find((o) => o.orderId === orderId)?.status).toBe("canceled");
  });
});

describe("충전 웹훅", () => {
  function post(body: Record<string, unknown>, secret = TEST_PAYMENT_WEBHOOK_SECRET) {
    const raw = JSON.stringify(body);
    const { signature, time } = signTossWebhook(raw, secret, { time: String(Math.floor(h.now().getTime() / 1000)) });
    return request(h.app)
      .post("/api/billing/credits/webhook")
      .set("Content-Type", "application/json")
      .set("tosspayments-webhook-signature", signature)
      .set("tosspayments-webhook-transmission-time", time)
      .send(raw);
  }

  it("시크릿 없으면 503, 서명 틀리면 401", async () => {
    setup({ credits: { webhookSecret: "" } });
    expect((await post({ eventType: "PAYMENT_STATUS_CHANGED", data: {} })).status).toBe(503);
    setup();
    expect((await post({ eventType: "PAYMENT_STATUS_CHANGED", data: {} }, "0".repeat(64))).status).toBe(401);
  });

  it("PAYMENT_STATUS_CHANGED(DONE): 조회로 다시 확인한 뒤 지급 1회, 같은 이벤트 중복은 무시", async () => {
    const { orderId } = await startOrder();
    h.credits.toss.approve(orderId, "pk_hook", 30000);
    const event = { eventType: "PAYMENT_STATUS_CHANGED", createdAt: "2027-01-10T14:00:05", data: { paymentKey: "pk_hook", orderId, status: "DONE" } };
    expect((await post(event)).status).toBe(200);
    expect(h.credits.store.orders[0]?.status).toBe("paid");
    expect(h.credits.toss.lookupCalls).toContain("pk_hook");
    expect((await post(event)).status).toBe(200);
    expect(h.credits.store.ledger.filter((e) => e.entryType === "grant")).toHaveLength(1);
  });

  it("상점관리자 직접 취소(우리 환불 없음) → 알림만, 크레딧 자동 회수 없음", async () => {
    const orderId = await buy();
    await h.credits.toss.cancelPayment(`pk_${orderId}`, { cancelReason: "console", idempotencyKey: "console-cancel-1" });
    const res = await post({ eventType: "CANCEL_STATUS_CHANGED", data: { paymentKey: `pk_${orderId}`, orderId, status: "CANCELED" } });
    expect(res.status).toBe(200);
    expect(alerts("credit_external_cancel")).toHaveLength(1);
    expect(h.credits.store.balanceOf(ADULT)).toBe(320);
  });

  it("빌링(pq_) 주문 이벤트는 무시", async () => {
    const res = await post({ eventType: "PAYMENT_STATUS_CHANGED", data: { paymentKey: "pk_basic", orderId: "pq_abc", status: "DONE" } });
    expect(res.status).toBe(200);
    expect(h.credits.toss.lookupCalls).toHaveLength(0);
  });
});

describe("충전 일일 대조", () => {
  it("KST 05:00 이후 1회: cr_ 거래 ↔ 주문, 원장 정합성 — 불일치 0이면 알림 없음, 원장이 어긋나면 credit_ledger_mismatch", async () => {
    const orderId = await buy();
    h.credits.toss.transactions = [{ transactionKey: "tx1", paymentKey: `pk_${orderId}`, orderId, status: "DONE", transactionAt: h.now().toISOString(), amount: 30000, method: "카드" }];
    h.setNow(kst("2027-01-11T05:10"));
    const first = await h.deps.jobs.run("all");
    expect(first.creditOrders?.daily).toMatchObject({ transactions: 1, ordersCompared: 1, mismatches: 0, ledgerMismatches: 0, partial: false });
    expect(alerts("credit_ledger_mismatch")).toHaveLength(0);
    // 같은 날 다시는 돌지 않는다.
    h.setNow(kst("2027-01-11T06:00"));
    expect((await h.deps.jobs.run("all")).creditOrders?.daily).toBeNull();
    // 다음 날: 잔액을 일부러 어긋나게 한다.
    h.credits.store.accounts.set(ADULT, { balance: 1 });
    h.setNow(kst("2027-01-12T05:10"));
    h.credits.toss.transactions = [];
    const third = await h.deps.jobs.run("all");
    expect(third.creditOrders?.daily?.ledgerMismatches).toBe(1);
    expect(alerts("credit_ledger_mismatch")).toHaveLength(1);
    expect(logs.some((l) => l.startsWith("[credit-reconcile-daily]"))).toBe(true);
  });

  it("토스에 있는데 DB에 없는 cr_ 거래 → toss_unknown_order", async () => {
    h.credits.toss.transactions = [{ transactionKey: "tx9", paymentKey: "pk_ghost", orderId: `cr_${"9".repeat(32)}`, status: "DONE", transactionAt: h.now().toISOString(), amount: 1000, method: "카드" }];
    h.setNow(kst("2027-01-11T05:10"));
    const res = await h.deps.jobs.run("all");
    expect(res.creditOrders?.daily?.mismatches).toBe(1);
    expect(alerts("toss_unknown_order")).toHaveLength(1);
  });
});

describe("코드 리뷰 수정(2026-12-20)", () => {
  const adminRefund = (body: Record<string, unknown>) => request(h.app).post("/admin/billing/credits/refund").set(adminHeaders()).send(body);
  const tick = async () => (await h.deps.jobs.run("all")).creditOrders;

  /** HTTP 없이 지급된 주문을 만든다(대량 준비용). */
  async function paidOrder(n: number): Promise<string> {
    const orderId = `cr_${n.toString(16).padStart(32, "0")}`;
    const created = await h.credits.store.createOrder({
      userId: ADULT,
      packId: "credit_10000",
      orderId,
      tossMode: "test",
      pricingVersion: "cpp10-wpc100",
      termsVersion: "terms-v1.2",
      refundPolicyVersion: "refund-v1",
      shownAmount: 10000,
      shownCredits: 100,
      shownCreditsPerProblem: 10,
      ageDeclaration: "adult_19_plus",
      guardianConsentId: null,
      consentedAt: h.now(),
    });
    expect(created.outcome).toBe("created");
    const payment = h.credits.toss.approve(orderId, `pk_${orderId}`, 10000);
    const applied = await h.credits.store.applyPaid({ orderId, paymentKey: payment.paymentKey, totalAmount: 10000, approvedAt: h.now(), raw: null });
    expect(applied.outcome).toBe("paid");
    return orderId;
  }

  it("[1] 지급 전 주문이 토스에서 CANCELED → 지급하지 않고 failed + critical 알림(tick)", async () => {
    const { orderId } = await startOrder();
    h.credits.toss.confirmPlan.push({ type: "error", error: new TossNetworkError("timeout", "t") });
    await confirm(orderId);
    const payment = h.credits.toss.approve(orderId, `pk_${orderId}`, 30000);
    payment.status = "CANCELED";
    payment.cancels = [{ transactionKey: "tx-c", cancelAmount: 30000, canceledAt: h.now().toISOString(), cancelStatus: "DONE" }];
    h.setNow(new Date(h.now().getTime() + 3 * 60_000));
    await tick();
    expect(h.credits.store.orders[0]).toMatchObject({ status: "failed", failureCode: "TOSS_CANCELED_BEFORE_GRANT" });
    expect(h.credits.store.balanceOf(ADULT)).toBe(0);
    expect(h.credits.store.ledger.filter((e) => e.entryType === "grant")).toHaveLength(0);
    const alert = alerts("credit_canceled_before_grant");
    expect(alert).toHaveLength(1);
    expect(alert[0]).toContain('"level":"critical"');
  });

  it("[1] PARTIAL_CANCELED 웹훅도 지급하지 않는다", async () => {
    const { orderId } = await startOrder();
    const payment = h.credits.toss.approve(orderId, "pk_partial", 30000);
    payment.status = "PARTIAL_CANCELED";
    payment.cancels = [{ transactionKey: "tx-p", cancelAmount: 1000, canceledAt: h.now().toISOString(), cancelStatus: "DONE" }];
    const raw = JSON.stringify({ eventType: "PAYMENT_STATUS_CHANGED", data: { paymentKey: "pk_partial", orderId, status: "PARTIAL_CANCELED" } });
    const { signature, time } = signTossWebhook(raw, TEST_PAYMENT_WEBHOOK_SECRET, { time: String(Math.floor(h.now().getTime() / 1000)) });
    await request(h.app).post("/api/billing/credits/webhook").set("Content-Type", "application/json").set("tosspayments-webhook-signature", signature).set("tosspayments-webhook-transmission-time", time).send(raw);
    expect(h.credits.store.balanceOf(ADULT)).toBe(0);
    expect(h.credits.store.orders[0]?.status).toBe("failed");
  });

  it("[2] 취소 4xx(ALREADY_CANCELED_PAYMENT)인데 재조회하면 우리 금액이 반영돼 있음 → done(되돌리지 않음)", async () => {
    const orderId = await buy();
    // 토스에는 이미 전액 취소가 있다(앞선 요청이 반영됨).
    await h.credits.toss.cancelPayment(`pk_${orderId}`, { cancelReason: "earlier", idempotencyKey: "earlier-1" });
    h.credits.toss.cancelErrors.push(new TossApiError(400, "ALREADY_CANCELED_PAYMENT", "이미 취소"));
    const res = await adminRefund({ orderId, kind: "withdrawal_7d", expectedAmount: 30000, requestedAt: h.now().toISOString(), reason: "x", idempotencyKey: "fix-key-0001" });
    expect(res.body).toMatchObject({ status: "done", refundedAmount: 30000, orderStatus: "canceled" });
    expect(h.credits.store.balanceOf(ADULT)).toBe(0);
    expect(h.credits.store.ledger.map((e) => e.entryType)).toEqual(["grant", "refund_hold", "refund"]);
  });

  it("[2] 취소 4xx(ALREADY_CANCELED_PAYMENT)인데 재조회 합계가 안 맞음 → unknown 유지 + credit_refund_unclear(되돌리지 않음)", async () => {
    const orderId = await buy();
    h.credits.toss.cancelErrors.push(new TossApiError(400, "ALREADY_CANCELED_PAYMENT", "이미 취소"));
    const res = await adminRefund({ orderId, kind: "withdrawal_7d", expectedAmount: 30000, requestedAt: h.now().toISOString(), reason: "x", idempotencyKey: "fix-key-0002" });
    expect(res.body.status).toBe("unknown");
    expect(h.credits.store.balanceOf(ADULT)).toBe(0); // 회수 예약 유지
    expect(alerts("credit_refund_unclear")).toHaveLength(1);
    expect(h.credits.toss.lookupCalls).toContain(`pk_${orderId}`);
  });

  it("[2] 취소 4xx인데 재조회에 끝나지 않은 취소(IN_PROGRESS)가 있음 → unknown 유지 + 알림, refund_release 없음", async () => {
    const orderId = await buy();
    const payment = h.credits.toss.payments.get(orderId);
    expect(payment).toBeDefined();
    if (payment) payment.cancels = [{ transactionKey: "tx-ip", cancelAmount: 30000, canceledAt: h.now().toISOString(), cancelStatus: "IN_PROGRESS" }];
    h.credits.toss.cancelErrors.push(new TossApiError(400, "NOT_CANCELABLE_PAYMENT", "x"));
    const res = await adminRefund({ orderId, kind: "withdrawal_7d", expectedAmount: 30000, requestedAt: h.now().toISOString(), reason: "x", idempotencyKey: "fix-key-0004" });
    expect(res.body.status).toBe("unknown");
    expect(alerts("credit_refund_unclear")).toHaveLength(1);
    expect(alerts("credit_refund_failed")).toHaveLength(0);
    expect(h.credits.store.ledger.map((e) => e.entryType)).toEqual(["grant", "refund_hold"]);
    expect(h.credits.store.balanceOf(ADULT)).toBe(0);
  });

  it("[2] 재조회도 실패하면 unknown 유지", async () => {
    const orderId = await buy();
    h.credits.toss.cancelErrors.push(new TossApiError(400, "NOT_CANCELABLE_PAYMENT", "x"));
    h.credits.toss.lookupErrors.push(new TossNetworkError("timeout", "t"));
    const res = await adminRefund({ orderId, kind: "withdrawal_7d", expectedAmount: 30000, requestedAt: h.now().toISOString(), reason: "x", idempotencyKey: "fix-key-0003" });
    expect(res.body.status).toBe("unknown");
  });

  it("[3] 충전 일일 대조는 30건씩 커서로 이어 본다(같은 창의 나머지를 30분 뒤)", async () => {
    for (let i = 1; i <= 35; i += 1) await paidOrder(i);
    h.setNow(kst("2027-01-11T05:10"));
    const first = (await tick())?.daily;
    expect(first).toMatchObject({ ordersCompared: 30, partial: true });
    h.setNow(kst("2027-01-11T05:45"));
    const second = (await tick())?.daily;
    expect(second).toMatchObject({ ordersCompared: 5, partial: false, mismatches: 0 });
    const looked = new Set(h.credits.toss.lookupCalls);
    expect(looked.size).toBe(35);
  });

  it("[4] 웹훅 중복 키는 해시(200자 이하), 두 번째 PARTIAL_CANCELED(취소 건수 다름)는 중복이 아니다", async () => {
    const { creditWebhookDedupeKey } = await import("./creditWebhookService");
    const long = "p".repeat(400);
    const key = creditWebhookDedupeKey(long, "CANCEL_STATUS_CHANGED", "PARTIAL_CANCELED", [{ transactionKey: "t1" }]);
    expect(key).toMatch(/^cr:[0-9a-f]{64}$/);
    expect(key.length).toBeLessThanOrEqual(200);
    expect(creditWebhookDedupeKey(long, "CANCEL_STATUS_CHANGED", "PARTIAL_CANCELED", [{ transactionKey: "t1" }, { transactionKey: "t2" }])).not.toBe(key);
  });

  it("[6] 같은 환불 키를 다른 주문에 쓰면 key_conflict(SQL과 같은 판정, 메모리 저장소)", async () => {
    const a = await buy();
    const b = await buy("tok-other");
    const base = { kind: "claim" as const, amount: 100, reclaimPaid: 0, reclaimBonus: 0, expectPaidRemaining: 300, expectBonusRemaining: 20, requestedAt: h.now(), idempotencyKey: "same-key-0001", reason: "x", adminUserId: null };
    expect((await h.credits.store.requestRefund({ ...base, orderId: a })).outcome).toBe("requested");
    expect((await h.credits.store.requestRefund({ ...base, orderId: b })).outcome).toBe("key_conflict");
    expect((await h.credits.store.requestRefund({ ...base, orderId: a, kind: "paid_balance" })).outcome).toBe("key_conflict");
    expect((await h.credits.store.requestRefund({ ...base, orderId: a })).outcome).toBe("existing");
  });

  it("[7] 키 모드가 다른 unknown 주문: tick이 조회하지 않고 failed(TOSS_MODE_CHANGED)로 닫음 + critical 알림 1회", async () => {
    const { orderId } = await startOrder();
    h.credits.toss.confirmPlan.push({ type: "error", error: new TossNetworkError("timeout", "t") });
    await confirm(orderId);
    h.credits.store.patchOrder(orderId, { tossMode: "live" });
    const lookupsBefore = h.credits.toss.lookupCalls.length;
    h.setNow(new Date(h.now().getTime() + 3 * 60_000));
    await tick();
    expect(h.credits.toss.lookupCalls.length).toBe(lookupsBefore);
    expect(h.credits.store.orders[0]).toMatchObject({ status: "failed", failureCode: "TOSS_MODE_CHANGED" });
    const stuck = alerts("credit_order_stuck");
    expect(stuck).toHaveLength(1);
    expect(stuck[0]).toContain("TOSS_MODE_CHANGED");
    h.setNow(new Date(h.now().getTime() + 20 * 60_000));
    await tick();
    expect(alerts("credit_order_stuck")).toHaveLength(1); // 닫힌 뒤에는 다시 보지 않는다
    expect(h.credits.store.balanceOf(ADULT)).toBe(0);
  });

  it("[7] 키 모드가 다른 pending 주문: 30분 뒤 tick이 failed(TOSS_MODE_CHANGED)로 닫음 + warn 1회", async () => {
    const { orderId } = await startOrder();
    h.credits.store.patchOrder(orderId, { tossMode: "live" });
    h.setNow(new Date(h.now().getTime() + 31 * 60_000));
    await tick();
    expect(h.credits.store.orders[0]).toMatchObject({ status: "failed", failureCode: "TOSS_MODE_CHANGED" });
    expect(alerts("credit_mode_mismatch")).toHaveLength(1);
    expect(h.credits.toss.lookupCalls).toHaveLength(0);
  });

  it("[7] 관리자 환불: 주문 키 모드가 다르면 409, 토스 취소 없음", async () => {
    const paid = await buy();
    h.credits.store.patchOrder(paid, { tossMode: "live" });
    const refund = await adminRefund({ orderId: paid, kind: "withdrawal_7d", expectedAmount: 30000, requestedAt: h.now().toISOString(), reason: "x", idempotencyKey: "fix-key-0007" });
    expect(refund.status).toBe(409);
    expect(refund.body.error.details.reason).toBe("toss_mode_mismatch");
    expect(h.credits.toss.cancelCalls).toHaveLength(0);
  });

  it("[7] confirm: 주문 모드가 다르면 409 credit_order_not_payable(toss_mode_changed), 토스 호출 없음", async () => {
    const { orderId } = await startOrder();
    h.credits.store.patchOrder(orderId, { tossMode: "live" });
    const res = await confirm(orderId);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: "credit_order_not_payable", details: { reason: "toss_mode_changed" } });
    expect(h.credits.toss.confirmCalls).toHaveLength(0);
    expect(h.credits.store.orders[0]?.status).toBe("failed");
  });

  it("[7] 일일 대조: 모드가 다른 주문은 조회하지 않는다", async () => {
    const orderId = await paidOrder(1);
    h.credits.store.patchOrder(orderId, { tossMode: "live" });
    h.setNow(kst("2027-01-11T05:10"));
    await tick();
    expect(h.credits.toss.lookupCalls).not.toContain(orderId);
    expect(alerts("credit_mode_mismatch").length).toBeGreaterThan(0);
  });

  it("[8] 토스 상태가 IN_PROGRESS로 24시간 넘게 남으면 failed + credit_order_stuck", async () => {
    const { orderId } = await startOrder();
    h.credits.toss.confirmPlan.push({ type: "error", error: new TossNetworkError("timeout", "t") });
    await confirm(orderId);
    const payment = h.credits.toss.approve(orderId, `pk_${orderId}`, 30000);
    payment.status = "IN_PROGRESS";
    h.setNow(new Date(h.now().getTime() + 60 * 60_000));
    await tick();
    expect(h.credits.store.orders[0]?.status).toBe("unknown");
    h.setNow(new Date(h.now().getTime() + 24 * 60 * 60_000));
    await tick();
    expect(h.credits.store.orders[0]).toMatchObject({ status: "failed", failureCode: "TOSS_NONTERMINAL_TIMEOUT" });
    expect(alerts("credit_order_stuck")).toHaveLength(1);
  });

  it("[10] 환불된 주문: GET은 outcome 없이 status(+잔액), confirm은 409", async () => {
    const orderId = await buy();
    await adminRefund({ orderId, kind: "withdrawal_7d", expectedAmount: 30000, requestedAt: h.now().toISOString(), reason: "x", idempotencyKey: "fix-key-0010" });
    const res = await request(h.app).get(`/api/billing/credits/orders/${orderId}`).set(auth("tok-adult"));
    expect(res.body).toEqual({ orderId, status: "canceled", amount: 30000, credits: 300, bonusCredits: 20, balance: { balance: 0, paidBalance: 0, bonusBalance: 0 } });
    const again = await confirm(orderId);
    expect(again.status).toBe(409);
    expect(again.body.error).toMatchObject({ code: "credit_order_not_payable", details: { status: "canceled" } });
  });

  it("[11][13] 주문 생성: 보여 준 금액이 충전권과 다르면 conditions_changed, 판매 중지 충전권은 pack_not_found(메모리 저장소 = SQL)", async () => {
    const input = {
      userId: ADULT,
      packId: "credit_30000",
      orderId: `cr_${"b".repeat(32)}`,
      tossMode: "test" as const,
      pricingVersion: "cpp10-wpc100",
      termsVersion: "terms-v1.2",
      refundPolicyVersion: "refund-v1",
      shownAmount: 29000,
      shownCredits: 320,
      shownCreditsPerProblem: 10,
      ageDeclaration: "adult_19_plus" as const,
      guardianConsentId: null,
      consentedAt: h.now(),
    };
    expect((await h.credits.store.createOrder(input)).outcome).toBe("conditions_changed");
    h.credits.store.inactivePackIds.add("credit_30000");
    expect((await h.credits.store.createOrder({ ...input, shownAmount: 30000 })).outcome).toBe("pack_not_found");
    expect((await start()).status).toBe(404);
  });

  it("[12] 승인 전에는 사용자 paymentKey를 저장하지 않는다 — 지급 때 토스 응답 값으로 저장", async () => {
    const { orderId } = await startOrder();
    h.credits.toss.confirmPlan.push({ type: "error", error: new TossApiError(500, "FAILED_INTERNAL_SYSTEM_PROCESSING", "5xx") });
    await confirm(orderId, 30000, "tok-adult", "pk_user_supplied");
    expect(h.credits.store.orders[0]).toMatchObject({ status: "unknown", paymentKey: null });
    h.credits.toss.approve(orderId, "pk_from_toss", 30000);
    h.setNow(new Date(h.now().getTime() + 3 * 60_000));
    await tick();
    expect(h.credits.store.orders[0]).toMatchObject({ status: "paid", paymentKey: "pk_from_toss" });
  });

  it("[13] 탈퇴 회원(주문 user_id null)의 주문도 그 주문 lot의 계정으로 환불된다(SQL account_id와 같다)", async () => {
    const orderId = await buy();
    h.credits.store.detachUser(ADULT);
    const res = await adminRefund({ orderId, kind: "withdrawal_7d", expectedAmount: 30000, requestedAt: h.now().toISOString(), reason: "탈퇴 후 환불", idempotencyKey: "fix-key-0013" });
    expect(res.body).toMatchObject({ status: "done", orderStatus: "canceled" });
    expect(h.credits.store.refunds[0]?.userId).toBeNull();
    expect(h.credits.store.balanceOf(ADULT)).toBe(0);
  });
});

describe("지급 전 일부 취소 → 남은 금액 자동 취소(2026-12-20 오너 결정)", () => {
  const tick = async () => (await h.deps.jobs.run("all")).creditOrders;

  /** 토스에 결제를 만들고 1,000원을 먼저 취소해 둔다(지급 전 PARTIAL_CANCELED). */
  function partiallyCanceled(orderId: string) {
    const payment = h.credits.toss.approve(orderId, `pk_${orderId}`, 30000);
    payment.status = "PARTIAL_CANCELED";
    payment.cancels = [{ transactionKey: "tx-first", cancelAmount: 1000, canceledAt: h.now().toISOString(), cancelStatus: "DONE" }];
    return payment;
  }

  function expectAutoRemainderDone(orderId: string, failureCode = "TOSS_CANCELED_BEFORE_GRANT") {
    expect(h.credits.toss.cancelCalls).toEqual([
      { paymentKey: `pk_${orderId}`, input: { cancelReason: "결제 일부 취소로 남은 금액 자동 환불", cancelAmount: 29000, idempotencyKey: `cra_${orderId}` } },
    ]);
    expect(h.credits.toss.payments.get(orderId)?.status).toBe("CANCELED");
    expect(h.credits.store.refunds).toHaveLength(1);
    expect(h.credits.store.refunds[0]).toMatchObject({ kind: "auto_remainder", status: "done", refundAmount: 29000, reclaimedPaid: 0, reclaimedBonus: 0, idempotencyKey: `cra_${orderId}` });
    expect(h.credits.store.orders[0]).toMatchObject({ status: "failed", failureCode, refundedAmount: 0 });
    expect(h.credits.store.balanceOf(ADULT)).toBe(0);
    expect(h.credits.store.ledger).toHaveLength(0);
    expect(alerts("credit_auto_remainder_done")).toHaveLength(1);
  }

  it("confirm 경로: 승인 응답 유실 → 조회에 PARTIAL_CANCELED → 지급 0, 남은 29,000원 바로 자동 취소", async () => {
    const { orderId } = await startOrder();
    partiallyCanceled(orderId);
    h.credits.toss.confirmPlan.push({ type: "error", error: new TossNetworkError("timeout", "t") });
    const res = await confirm(orderId);
    expect(res.body.outcome).toBe("payment_failed");
    expectAutoRemainderDone(orderId);
    expect(alerts("credit_canceled_before_grant")).toHaveLength(1);
  });

  it("tick 조회 경로: unknown 주문 → 자동 취소, 다음 tick·웹훅(우리 취소 반영 CANCELED)은 알림·전송을 반복하지 않는다", async () => {
    const { orderId } = await startOrder();
    h.credits.toss.confirmPlan.push({ type: "error", error: new TossNetworkError("timeout", "t") });
    h.credits.toss.lookupErrors.push(new TossNetworkError("timeout", "t"));
    await confirm(orderId);
    partiallyCanceled(orderId);
    h.setNow(new Date(h.now().getTime() + 3 * 60_000));
    await tick();
    expectAutoRemainderDone(orderId);
    const raw = JSON.stringify({ eventType: "CANCEL_STATUS_CHANGED", data: { paymentKey: `pk_${orderId}`, orderId, status: "CANCELED", cancels: [{ transactionKey: `cra_${orderId}` }] } });
    const { signature, time } = signTossWebhook(raw, TEST_PAYMENT_WEBHOOK_SECRET, { time: String(Math.floor(h.now().getTime() / 1000)) });
    await request(h.app).post("/api/billing/credits/webhook").set("Content-Type", "application/json").set("tosspayments-webhook-signature", signature).set("tosspayments-webhook-transmission-time", time).send(raw);
    h.setNow(new Date(h.now().getTime() + 10 * 60_000));
    await tick();
    expect(h.credits.toss.cancelCalls).toHaveLength(1);
    expect(alerts("credit_canceled_before_grant")).toHaveLength(1);
  });

  it("웹훅 경로: 기록만 하고(5초 예산) tick이 보낸다", async () => {
    const { orderId } = await startOrder();
    partiallyCanceled(orderId);
    const raw = JSON.stringify({ eventType: "PAYMENT_STATUS_CHANGED", data: { paymentKey: `pk_${orderId}`, orderId, status: "PARTIAL_CANCELED" } });
    const { signature, time } = signTossWebhook(raw, TEST_PAYMENT_WEBHOOK_SECRET, { time: String(Math.floor(h.now().getTime() / 1000)) });
    await request(h.app).post("/api/billing/credits/webhook").set("Content-Type", "application/json").set("tosspayments-webhook-signature", signature).set("tosspayments-webhook-transmission-time", time).send(raw);
    expect(h.credits.toss.cancelCalls).toHaveLength(0);
    expect(h.credits.store.refunds[0]).toMatchObject({ kind: "auto_remainder", status: "requested", refundAmount: 29000 });
    h.setNow(new Date(h.now().getTime() + 3 * 60_000));
    await tick();
    expectAutoRemainderDone(orderId);
  });

  it("일일 대조 경로: 닫힌(failed) 주문이 토스에서 PARTIAL_CANCELED → 자동 취소", async () => {
    const { orderId } = await startOrder();
    await h.credits.store.markFailed(orderId, "PAY_PROCESS_CANCELED", "x", ["pending"]);
    partiallyCanceled(orderId);
    h.credits.toss.transactions = [{ transactionKey: "tx1", paymentKey: `pk_${orderId}`, orderId, status: "PARTIAL_CANCELED", transactionAt: h.now().toISOString(), amount: 30000, method: "카드" }];
    h.setNow(kst("2027-01-11T05:10"));
    await tick();
    expectAutoRemainderDone(orderId, "PAY_PROCESS_CANCELED"); // 이미 닫힌 주문의 실패 사유는 바꾸지 않는다
  });

  it("늦은 지급 경합: confirm이 DONE을 기다리는 사이 웹훅이 PARTIAL_CANCELED로 닫음 → 늦은 DONE으로도 지급 0, critical(late_done) 1회", async () => {
    const { orderId } = await startOrder();
    let release: () => void = () => undefined;
    h.credits.toss.confirmPlan.push({ type: "hang", release: new Promise<void>((r) => (release = r)) });
    const pending = confirm(orderId);
    for (let i = 0; i < 20 && h.credits.store.orders[0]?.status !== "confirming"; i += 1) await new Promise((r) => setTimeout(r, 5));
    partiallyCanceled(orderId);
    const raw = JSON.stringify({ eventType: "PAYMENT_STATUS_CHANGED", data: { paymentKey: `pk_${orderId}`, orderId, status: "PARTIAL_CANCELED" } });
    const { signature, time } = signTossWebhook(raw, TEST_PAYMENT_WEBHOOK_SECRET, { time: String(Math.floor(h.now().getTime() / 1000)) });
    await request(h.app).post("/api/billing/credits/webhook").set("Content-Type", "application/json").set("tosspayments-webhook-signature", signature).set("tosspayments-webhook-transmission-time", time).send(raw);
    expect(h.credits.store.orders[0]).toMatchObject({ status: "failed", failureCode: "TOSS_CANCELED_BEFORE_GRANT" });
    release();
    const res = await pending;
    expect(res.body.outcome).toBe("payment_failed");
    expect(h.credits.store.balanceOf(ADULT)).toBe(0);
    expect(h.credits.store.ledger.filter((e) => e.entryType === "grant")).toHaveLength(0);
    expect(h.credits.store.orders[0]?.status).toBe("failed");
    expect(alerts("credit_canceled_before_grant").filter((l) => l.includes("late_done"))).toHaveLength(1);
  });

  it("일일 대조: 이미 닫힌 주문은 처음 감지 때만 알림(다음 날 다시 알리지 않음), 전액 취소된 닫힌 주문은 알림 없음", async () => {
    const { orderId } = await startOrder();
    await h.credits.store.markFailed(orderId, "PAY_PROCESS_CANCELED", "x", ["pending"]);
    partiallyCanceled(orderId);
    h.credits.toss.transactions = [{ transactionKey: "tx1", paymentKey: `pk_${orderId}`, orderId, status: "PARTIAL_CANCELED", transactionAt: h.now().toISOString(), amount: 30000, method: "카드" }];
    h.setNow(kst("2027-01-11T05:10"));
    await tick();
    expect(alerts("credit_canceled_before_grant")).toHaveLength(1);
    h.setNow(kst("2027-01-12T05:10"));
    await tick();
    h.setNow(kst("2027-01-13T05:10"));
    await tick();
    expect(alerts("credit_canceled_before_grant")).toHaveLength(1);
    expect(h.credits.toss.cancelCalls).toHaveLength(1);
  });

  it("일일 대조: 전액 CANCELED인 닫힌 주문은 알림·기록·전송 없음", async () => {
    const { orderId } = await startOrder();
    await h.credits.store.markFailed(orderId, "PAY_PROCESS_CANCELED", "x", ["pending"]);
    const payment = partiallyCanceled(orderId);
    payment.status = "CANCELED";
    payment.cancels = [{ transactionKey: "tx-all", cancelAmount: 30000, canceledAt: h.now().toISOString(), cancelStatus: "DONE" }];
    h.credits.toss.transactions = [{ transactionKey: "tx1", paymentKey: `pk_${orderId}`, orderId, status: "CANCELED", transactionAt: h.now().toISOString(), amount: 30000, method: "카드" }];
    h.setNow(kst("2027-01-11T05:10"));
    await tick();
    expect(alerts("credit_canceled_before_grant")).toHaveLength(0);
    expect(h.credits.store.refunds).toHaveLength(0);
    expect(h.credits.toss.cancelCalls).toHaveLength(0);
  });

  it("전부 CANCELED인 지급 전 주문은 지금처럼(지급 0, 알림), 자동 취소 기록·전송 없음", async () => {
    const { orderId } = await startOrder();
    const payment = partiallyCanceled(orderId);
    payment.status = "CANCELED";
    payment.cancels = [{ transactionKey: "tx-all", cancelAmount: 30000, canceledAt: h.now().toISOString(), cancelStatus: "DONE" }];
    h.credits.toss.confirmPlan.push({ type: "error", error: new TossNetworkError("timeout", "t") });
    await confirm(orderId);
    expect(h.credits.toss.cancelCalls).toHaveLength(0);
    expect(h.credits.store.refunds).toHaveLength(0);
    expect(alerts("credit_canceled_before_grant")).toHaveLength(1);
  });
});

describe("크레딧 사용 내역(GET /billing/credits/history)", () => {
  async function useOne(key: string, finish: "commit" | "release"): Promise<void> {
    h.setNow(new Date(h.now().getTime() + 60_000));
    const held = await h.credits.store.hold({ userId: ADULT, chargeKey: key, credits: 10, problemId: key, route: "solve", ttlSeconds: 600 });
    if (held.outcome !== "held") throw new Error(`hold ${held.outcome}`);
    if (finish === "commit") await h.credits.store.commit(held.chargeId);
    else await h.credits.store.release(held.chargeId, "error");
  }

  it("충전·문제 풀이·풀이 취소를 최신순으로, 잔액과 함께 보여 준다(증감 0인 확정 행은 뺀다)", async () => {
    h.credits.store.nowMs = () => h.now().getTime();
    await buy();
    await useOne("p-1", "commit");
    await useOne("p-2", "release");
    const res = await request(h.app).get("/api/billing/credits/history").set(auth("tok-adult"));
    expect(res.status).toBe(200);
    const rows = (res.body.items as { kind: string; label: string; delta: number; balanceAfter: number }[]).map((i) => [i.kind, i.label, i.delta, i.balanceAfter]);
    expect(rows).toEqual([
      ["use_cancel", "풀이 취소로 돌려받음", 10, 310],
      ["use", "문제 풀이", -10, 300],
      ["use", "문제 풀이", -10, 310],
      ["charge", "충전", 320, 320],
    ]);
    expect(res.body.nextCursor).toBeNull();
  });

  it("limit·nextCursor로 이어 본다, 남의 내역은 보이지 않는다, 판매가 닫혀 있어도 조회된다", async () => {
    h.credits.store.nowMs = () => h.now().getTime();
    await buy();
    await useOne("p-1", "commit");
    await useOne("p-2", "commit");
    const first = await request(h.app).get("/api/billing/credits/history?limit=2").set(auth("tok-adult"));
    expect((first.body.items as { delta: number }[]).map((i) => i.delta)).toEqual([-10, -10]);
    expect(typeof first.body.nextCursor).toBe("string");
    const second = await request(h.app).get(`/api/billing/credits/history?limit=2&cursor=${first.body.nextCursor as string}`).set(auth("tok-adult"));
    expect((second.body.items as { delta: number }[]).map((i) => i.delta)).toEqual([320]);
    expect(second.body.nextCursor).toBeNull();

    const other = await request(h.app).get("/api/billing/credits/history").set(auth("tok-other"));
    expect(other.body).toEqual({ items: [], nextCursor: null });

    setup({ credits: { paymentConfig: { ok: false, reason: "payment_keys_missing" } } });
    const closed = await request(h.app).get("/api/billing/credits/history").set(auth("tok-adult"));
    expect(closed.status).toBe(200);
  });

  it("잘못된 커서는 400", async () => {
    const res = await request(h.app).get("/api/billing/credits/history?cursor=bad").set(auth("tok-adult"));
    expect(res.status).toBe(400);
  });
});
