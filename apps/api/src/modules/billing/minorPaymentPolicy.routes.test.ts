/**
 * 만 19세 미만 Basic 결제 정책 통합 테스트(약관 v1.2 제6조의8 제2항, 오너 결정 2026-12-20).
 * 보호자 본인확인 절차가 준비되기 전(정책 닫힘)에는 미성년이 Basic(토스·Apple) 결제를 새로 시작할 수 없다 — 승인된 보호자 동의가 있어도.
 * 실제 createApp + 실제 라우터, 메모리 저장소, 가짜 토스·App Store. 하네스 기본은 열림이고 여기서 `setMinorPaymentOpen(false)`로 닫는다.
 */
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { kst } from "../../test-support/billingFixtures";
import { createHarness, TEST_CRON_SECRET, type Harness } from "../../test-support/billingPhase2Harness";

const getUserMock = vi.fn();

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ auth: { getUser: getUserMock } })),
}));

const REASON = { reason: "guardian_verification_unavailable" };
const MESSAGE = "만 19세 미만은 보호자 본인확인 절차가 준비된 뒤 결제할 수 있어요.";
const DAY = 24 * 60 * 60 * 1000;

let userSeq = 0;
let USERS: Record<string, string> = {};
let MINOR = "";

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

let h: Harness;

beforeEach(() => {
  vi.restoreAllMocks();
  for (const method of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, method).mockImplementation(() => undefined);
  userSeq += 1;
  const n = String(userSeq).padStart(8, "0");
  USERS = {
    "tok-adult": `a${n.slice(1)}-0000-4000-8000-0000000000a1`,
    "tok-minor": `b${n.slice(1)}-0000-4000-8000-0000000000b1`,
  };
  MINOR = USERS["tok-minor"] ?? "";
  getUserMock.mockReset();
  getUserMock.mockImplementation((token: string) => {
    const id = USERS[token];
    if (!id) return Promise.resolve({ data: { user: null }, error: { message: "invalid" } });
    return Promise.resolve({ data: { user: { id, created_at: kst("2026-11-20T10:00").toISOString(), user_metadata: {} } }, error: null });
  });
  h = createHarness({ now: kst("2027-01-15T14:00"), apple: {} });
  for (const id of Object.values(USERS)) h.store.addUser(id, { trialEndsAt: kst("2027-01-10T10:00"), email: "student@example.com", nickname: "학생" });
});

afterEach(() => {
  vi.restoreAllMocks();
});

let authSeq = 0;
function newAuthKey(): string {
  authSeq += 1;
  return `auth-key-MINOR-RAW-${authSeq}`;
}

async function declare(token: string, declaration: "adult_19_plus" | "minor_under_19") {
  expect((await request(h.app).post("/api/billing/age-declaration").set(auth(token)).send({ declaration })).status).toBe(200);
}

/** 정책이 열려 있을 때 보호자 동의를 받아 둔다(정책 시행 전 동의 흉내). */
async function approveGuardian(token = "tok-minor") {
  const sent = await request(h.app)
    .post("/api/billing/guardian-consents")
    .set(auth(token))
    .send({ guardianName: "김보호", relation: "mother", email: "guardian@example.com" });
  expect(sent.status).toBe(201);
  const decided = await request(h.app)
    .post(`/api/guardian-consents/${h.notifier.lastConsentToken()}/decision`)
    .send({ decision: "approve", guardianNameConfirm: "김보호" });
  expect(decided.status).toBe(200);
}

function start(token: string) {
  return request(h.app)
    .post("/api/billing/checkout/start")
    .set(auth(token))
    .send({ planId: "basic_monthly", agreeRecurring: true, agreeTermsRefund: true, shownNextBillingDate: "2027-02-15" });
}

async function subscribe(token: string) {
  const started = await start(token);
  expect(started.status).toBe(200);
  const { checkoutId, customerKey } = started.body as { checkoutId: string; customerKey: string };
  const confirmed = await request(h.app).post("/api/billing/checkout/confirm").set(auth(token)).send({ checkoutId, authKey: newAuthKey(), customerKey });
  expect(confirmed.body.outcome).toBe("succeeded");
  return { checkoutId, customerKey };
}

function preview(token: string) {
  return request(h.app).get("/api/billing/checkout-preview").set(auth(token));
}

function expectUnavailable(res: request.Response) {
  expect(res.status).toBe(403);
  expect(res.body.error).toMatchObject({ code: "guardian_consent_required", message: MESSAGE, details: REASON });
}

describe("정책 닫힘 — 미성년 Basic(토스) 결제", () => {
  it("preview: 승인 동의가 없어도·있어도 blocker guardian_verification_unavailable", async () => {
    await declare("tok-minor", "minor_under_19");
    h.setMinorPaymentOpen(false);
    expect((await preview("tok-minor")).body).toMatchObject({ available: true, blocker: "guardian_verification_unavailable", ageDeclaration: "minor_under_19" });

    h.setMinorPaymentOpen(true);
    await approveGuardian();
    expect((await preview("tok-minor")).body.blocker).toBeNull();
    h.setMinorPaymentOpen(false);
    expect((await preview("tok-minor")).body.blocker).toBe("guardian_verification_unavailable");
  });

  it("start: 승인 동의가 있어도 403 reason, 세션·동의 기록 0, 토스 호출 0", async () => {
    await declare("tok-minor", "minor_under_19");
    await approveGuardian();
    h.setMinorPaymentOpen(false);
    expectUnavailable(await start("tok-minor"));
    expect(h.store.sessions()).toHaveLength(0);
    expect(h.store.consents()).toHaveLength(0);
    expect(h.toss.actualCharges).toBe(0);
  });

  it("confirm: 정책이 열려 있을 때 만든 세션도 닫힌 뒤에는 403 reason, 청구 0", async () => {
    await declare("tok-minor", "minor_under_19");
    await approveGuardian();
    const started = await start("tok-minor");
    expect(started.status).toBe(200);
    const { checkoutId, customerKey } = started.body as { checkoutId: string; customerKey: string };
    h.setMinorPaymentOpen(false);
    const confirmed = await request(h.app).post("/api/billing/checkout/confirm").set(auth("tok-minor")).send({ checkoutId, authKey: newAuthKey(), customerKey });
    expectUnavailable(confirmed);
    expect(h.toss.actualCharges).toBe(0);
  });

  it("retry(incomplete): 첫 결제가 거절된 미성년도 닫힌 뒤에는 재결제 403 reason", async () => {
    await declare("tok-minor", "minor_under_19");
    await approveGuardian();
    const started = await start("tok-minor");
    const { checkoutId, customerKey } = started.body as { checkoutId: string; customerKey: string };
    h.toss.queueCharge({ type: "decline" });
    const confirmed = await request(h.app).post("/api/billing/checkout/confirm").set(auth("tok-minor")).send({ checkoutId, authKey: newAuthKey(), customerKey });
    expect(confirmed.body.outcome).toBe("payment_failed");
    h.setMinorPaymentOpen(false);
    const charges = h.toss.actualCharges;
    expectUnavailable(await request(h.app).post("/api/billing/retry").set(auth("tok-minor")).send({ agreeRecurring: true, agreeTermsRefund: true }));
    expect(h.toss.actualCharges).toBe(charges);
  });

  it("past_due 재결제: 닫힌 뒤에는 403 reason, 청구 0", async () => {
    await declare("tok-minor", "minor_under_19");
    await approveGuardian();
    await subscribe("tok-minor");
    h.setNow(kst("2027-02-15T03:00"));
    h.toss.queueCharge({ type: "decline" });
    const tick = await request(h.app).post("/internal/billing/tick").set("Authorization", `Bearer ${TEST_CRON_SECRET}`);
    expect(tick.status).toBe(200);
    expect(h.store.subscriptions().find((s) => s.userId === MINOR)?.status).toBe("past_due");
    h.setNow(kst("2027-02-15T10:00"));
    h.setMinorPaymentOpen(false);
    const charges = h.toss.actualCharges;
    expectUnavailable(await request(h.app).post("/api/billing/retry").set(auth("tok-minor")).send({ agreeRecurring: true, agreeTermsRefund: true }));
    expect(h.toss.actualCharges).toBe(charges);
  });

  it("보호자 동의 요청 POST: 발송기가 있어도 403 reason, 저장·발송 0 / 이미 승인 동의가 있어도 403", async () => {
    await declare("tok-minor", "minor_under_19");
    h.setMinorPaymentOpen(false);
    const res = await request(h.app)
      .post("/api/billing/guardian-consents")
      .set(auth("tok-minor"))
      .send({ guardianName: "김보호", relation: "mother", email: "guardian@example.com" });
    expectUnavailable(res);
    expect(h.store.guardians()).toHaveLength(0);
    expect(h.notifier.requests).toHaveLength(0);

    h.setMinorPaymentOpen(true);
    await approveGuardian();
    h.setMinorPaymentOpen(false);
    const again = await request(h.app)
      .post("/api/billing/guardian-consents")
      .set(auth("tok-minor"))
      .send({ guardianName: "김보호", relation: "mother", email: "guardian@example.com" });
    expectUnavailable(again);
  });

  it("발송기가 닫혀 있어도(운영 기본) 503보다 403 reason이 먼저", async () => {
    await declare("tok-minor", "minor_under_19");
    h.setMinorPaymentOpen(false);
    h.notifier.available = false;
    const res = await request(h.app)
      .post("/api/billing/guardian-consents")
      .set(auth("tok-minor"))
      .send({ guardianName: "김보호", relation: "mother", email: "guardian@example.com" });
    expectUnavailable(res);
  });

  it("보호자 공개 링크 조회·결정은 그대로 동작한다(정책 닫힘 전에 보낸 링크)", async () => {
    await declare("tok-minor", "minor_under_19");
    await request(h.app).post("/api/billing/guardian-consents").set(auth("tok-minor")).send({ guardianName: "김보호", relation: "mother", email: "guardian@example.com" });
    const token = h.notifier.lastConsentToken();
    h.setMinorPaymentOpen(false);
    expect((await request(h.app).get(`/api/guardian-consents/${token}`)).status).toBe(200);
    expect((await request(h.app).post(`/api/guardian-consents/${token}/decision`).send({ decision: "approve", guardianNameConfirm: "김보호" })).status).toBe(200);
    // 그래도 결제는 열리지 않는다.
    expect((await preview("tok-minor")).body.blocker).toBe("guardian_verification_unavailable");
  });
});

describe("정책 닫힘 — 미성년 Apple", () => {
  it("구매 자격: 승인 동의가 있어도 403 reason", async () => {
    await declare("tok-minor", "minor_under_19");
    await approveGuardian();
    expect((await request(h.app).get("/api/billing/apple/purchase-eligibility").set(auth("tok-minor"))).status).toBe(200);
    h.setMinorPaymentOpen(false);
    expectUnavailable(await request(h.app).get("/api/billing/apple/purchase-eligibility").set(auth("tok-minor")));
  });

  it("무동의 Apple 구독자: preview blocker guardian_verification_unavailable, 구독 관리 actions.requestGuardian false(열리면 true)", async () => {
    await declare("tok-minor", "minor_under_19");
    const purchase = h.apple.world.purchase({
      appAccountToken: await h.store.repo.ensureCustomerKey(MINOR),
      environment: "Production",
      purchaseDate: h.now(),
      expiresDate: new Date(h.now().getTime() + 31 * DAY),
      autoRenew: 1,
    });
    expect((await request(h.app).post("/api/billing/apple/transactions").set(auth("tok-minor")).send({ signedTransaction: purchase.signedTransaction, source: "purchase" })).status).toBe(200);

    h.setMinorPaymentOpen(false);
    expect((await preview("tok-minor")).body).toMatchObject({ blocker: "guardian_verification_unavailable", otherProvider: { provider: "apple", status: "active" } });
    expect((await request(h.app).get("/api/billing/subscription").set(auth("tok-minor"))).body.actions.requestGuardian).toBe(false);

    h.setMinorPaymentOpen(true);
    expect((await preview("tok-minor")).body.blocker).toBe("guardian_consent_required");
    expect((await request(h.app).get("/api/billing/subscription").set(auth("tok-minor"))).body.actions.requestGuardian).toBe(true);
  });

  it("동의받은 Apple 구독자는 닫혀도 other_provider 그대로", async () => {
    await declare("tok-minor", "minor_under_19");
    await approveGuardian();
    const purchase = h.apple.world.purchase({
      appAccountToken: await h.store.repo.ensureCustomerKey(MINOR),
      environment: "Production",
      purchaseDate: h.now(),
      expiresDate: new Date(h.now().getTime() + 31 * DAY),
      autoRenew: 1,
    });
    await request(h.app).post("/api/billing/apple/transactions").set(auth("tok-minor")).send({ signedTransaction: purchase.signedTransaction, source: "purchase" });
    h.setMinorPaymentOpen(false);
    expect((await preview("tok-minor")).body.blocker).toBe("other_provider");
  });
});

describe("성인은 정책과 무관", () => {
  it("닫힘이어도 preview blocker null, 구독 성공", async () => {
    h.setMinorPaymentOpen(false);
    await declare("tok-adult", "adult_19_plus");
    expect((await preview("tok-adult")).body.blocker).toBeNull();
    await subscribe("tok-adult");
    expect((await request(h.app).get("/api/billing/apple/purchase-eligibility").set(auth("tok-adult"))).status).toBe(409);
  });
});

describe("정책 열림 — 기존 보호자 동의 흐름", () => {
  it("동의 승인 뒤 미성년 구독 성공", async () => {
    await declare("tok-minor", "minor_under_19");
    expect((await preview("tok-minor")).body.blocker).toBe("guardian_consent_required");
    await approveGuardian();
    await subscribe("tok-minor");
    expect(h.store.subscriptions().find((s) => s.userId === MINOR)?.status).toBe("active");
  });
});
