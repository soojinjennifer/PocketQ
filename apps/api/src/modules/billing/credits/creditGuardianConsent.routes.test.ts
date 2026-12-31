/**
 * 만 19세 미만 크레딧 충전 1건의 보호자 동의(L1 §6B.8, 2026-12-25) 통합 테스트.
 * 실제 createApp + 실제 라우터, 메모리 저장소, 가짜 토스·포트원, 고정 시계. 실제 결제·본인인증·메일은 부르지 않는다.
 */
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TossApiError } from "../../../infrastructure/payments/toss/tossClient";
import { kst } from "../../../test-support/billingFixtures";
import { createHarness, type Harness, type HarnessOptions } from "../../../test-support/billingPhase2Harness";
import { evaluateCheckoutConfig } from "../checkoutAvailability";

const getUserMock = vi.fn();

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ auth: { getUser: getUserMock } })),
}));

const DAY = 24 * 60 * 60 * 1000;
const GUARDIAN = { guardianName: "김보호", relation: "mother", email: "guardian@example.com" };
const APPROVE = { decision: "approve", guardianNameConfirm: "김보호", guardianRelationshipConfirmed: true };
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
const START_10000 = { ...START, packId: "credit_10000", shownAmount: 10000, shownCredits: 100 };

/** 구독 결제가 꺼진 구성(운영 유료 오픈 상태: 크레딧만 연다). */
const BASIC_CLOSED = evaluateCheckoutConfig({
  enabled: false,
  secretKey: "",
  clientKey: "",
  liveKeysAllowed: false,
  encryptionKey: "",
  webOrigin: "",
  nodeEnv: "test",
});

let userSeq = 0;
let USERS: Record<string, string> = {};
let h: Harness;
let logs: string[];

const auth = (token = "tok-minor") => ({ Authorization: `Bearer ${token}` });

function setup(options: HarnessOptions = {}): void {
  h = createHarness({ config: BASIC_CLOSED, credits: {}, ...options });
  h.credits.toss.now = h.now;
  const ageDeclaredAt = kst("2026-12-20T10:00");
  h.store.addUser(USERS["tok-minor"] ?? "", { trialEndsAt: kst("2026-11-27T10:00"), nickname: "지민", ageDeclaration: "minor_under_19", ageDeclaredAt });
  h.store.addUser(USERS["tok-minor2"] ?? "", { trialEndsAt: kst("2026-11-27T10:00"), ageDeclaration: "minor_under_19", ageDeclaredAt });
  h.store.addUser(USERS["tok-adult"] ?? "", { trialEndsAt: kst("2026-11-27T10:00"), ageDeclaration: "adult_19_plus", ageDeclaredAt });
}

beforeEach(() => {
  vi.restoreAllMocks();
  logs = [];
  for (const method of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logs.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
    });
  }
  userSeq += 1;
  const n = String(userSeq).padStart(7, "0");
  USERS = {
    "tok-minor": `a${n}-0000-4000-8000-0000000000a1`,
    "tok-minor2": `b${n}-0000-4000-8000-0000000000b2`,
    "tok-adult": `c${n}-0000-4000-8000-0000000000c3`,
  };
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

const ask = (packId = "credit_30000", token = "tok-minor", body: Record<string, unknown> = GUARDIAN) =>
  request(h.app).post("/api/billing/credits/guardian-consents").set(auth(token)).send({ packId, ...body });
const current = () => request(h.app).get("/api/billing/credits/guardian-consents/current").set(auth());
const preview = () => request(h.app).get("/api/billing/credits/checkout-preview").set(auth());
const start = (body: Record<string, unknown> = START, token = "tok-minor") => request(h.app).post("/api/billing/credits/checkout/start").set(auth(token)).send(body);
const confirm = (orderId: string, amount = 30000) =>
  request(h.app).post("/api/billing/credits/checkout/confirm").set(auth()).send({ orderId, amount, paymentKey: `pk_${orderId}` });
const view = (token: string) => request(h.app).get(`/api/guardian-consents/${token}`);
const decide = (token: string, body: Record<string, unknown>) => request(h.app).post(`/api/guardian-consents/${token}/decision`).send(body);
const startIdentity = (token: string) => request(h.app).post(`/api/guardian-consents/${token}/identity-verification`);
const completeIdentity = (id: string) => request(h.app).post(`/api/guardian-identity-verifications/${id}/complete`);
const revoke = (token: string) => request(h.app).post(`/api/guardian-consents/${token}/revoke`);

async function requested(packId = "credit_30000"): Promise<string> {
  expect((await ask(packId)).status).toBe(201);
  return h.notifier.lastConsentToken();
}

async function identified(token: string): Promise<void> {
  const started = await startIdentity(token);
  expect(started.status).toBe(200);
  const { identityVerificationId } = started.body as { identityVerificationId: string };
  h.identityVerifier.setResult(identityVerificationId, { verified: true, referenceId: identityVerificationId, isAdult: true, nameMatches: true });
  expect((await completeIdentity(identityVerificationId)).status).toBe(200);
}

async function approved(packId = "credit_30000"): Promise<string> {
  const token = await requested(packId);
  await identified(token);
  const res = await decide(token, APPROVE);
  expect(res.status).toBe(200);
  expect(res.body.state).toBe("approved");
  return token;
}

async function ordered(body: Record<string, unknown> = START): Promise<string> {
  const res = await start(body);
  expect(res.status).toBe(200);
  return (res.body as { orderId: string }).orderId;
}

describe("구독 결제가 닫혀 있어도 충전 동의는 처음부터 끝까지 된다", () => {
  it("요청 → 보호자 조회 → 본인확인 → 승인 → 학생 결제 → 동의 소진", async () => {
    expect((await preview()).body).toMatchObject({ blocker: "guardian_consent_required", guardian: { status: "none", approvals: [] } });

    const res = await ask();
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: "pending", guardianNameMasked: "김*호" });
    expect(JSON.stringify(res.body)).not.toContain(GUARDIAN.email);
    expect(h.notifier.requests[0]).toMatchObject({ scope: "credit_packs", to: GUARDIAN.email, studentNickname: "지민" });
    expect((await preview()).body).toMatchObject({ blocker: "guardian_pending", guardian: { status: "pending", packId: "credit_30000" } });

    const token = h.notifier.lastConsentToken();
    const shown = await view(token);
    expect(shown.status).toBe(200);
    expect(shown.body).toMatchObject({
      state: "pending",
      scope: "credit_packs",
      plan: null,
      paymentMethods: ["card"],
      credit: { packId: "credit_30000", amount: 30000, credits: 300, bonusCredits: 20, totalCredits: 320, creditsPerProblem: 10, wonPerProblem: 1000 },
      identity: { required: true, verified: false },
    });

    // 본인확인 전 승인은 막는다.
    const early = await decide(token, APPROVE);
    expect(early.status).toBe(403);
    expect(early.body.error.code).toBe("guardian_identity_required");

    await identified(token);
    expect((await decide(token, APPROVE)).body.state).toBe("approved");
    expect(h.notifier.receipts[0]).toMatchObject({ scope: "credit_packs", decision: "approved" });
    const usable = await preview();
    expect(usable.body.blocker).toBeNull();
    expect(usable.body.guardian.approvals).toEqual([
      {
        packId: "credit_30000",
        guardianNameMasked: "김*호",
        decidedAt: h.now().toISOString(),
        usableUntil: new Date(h.now().getTime() + 7 * DAY).toISOString(),
      },
    ]);

    const orderId = await ordered();
    const consentId = h.store.guardians()[0]?.id;
    expect(h.credits.store.orders[0]?.guardianConsentId).toBe(consentId);
    const paid = await confirm(orderId);
    expect(paid.status).toBe(200);
    expect(paid.body.outcome).toBe("succeeded");
    expect(h.store.guardians()[0]?.consumedOrderId).toBe(h.credits.store.orders[0]?.id);

    // 동의 1건 = 충전 1건.
    const again = await start();
    expect(again.status).toBe(403);
    expect(again.body.error.code).toBe("guardian_consent_required");
    expect((await current()).body).toEqual({ status: "none", approvals: [] });
    expect((await preview()).body.blocker).toBe("guardian_consent_required");
    expect(h.store.subscriptions()).toHaveLength(0);

    const recorded = h.consent.events.filter((e) => e.consentType === "guardian_payment");
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.scope).toMatchObject({ purpose: "credit_packs", packId: "credit_30000", amount: 30000 });
    expect(logs.join("\n")).not.toContain(GUARDIAN.email);
    expect(logs.join("\n")).not.toContain(token);
  });

  it("동의한 충전권이 아니면 결제할 수 없다", async () => {
    await approved("credit_30000");
    const other = await start(START_10000);
    expect(other.status).toBe(403);
    expect(other.body.error.code).toBe("guardian_consent_required");
    expect(h.credits.store.orders).toHaveLength(0);
  });

  it("다른 학생은 그 동의를 쓸 수 없다", async () => {
    await approved();
    expect((await start(START, "tok-minor2")).status).toBe(403);
  });

  it("이미 쓸 수 있는 동의가 있으면 메일을 다시 보내지 않는다(200)", async () => {
    await approved();
    const res = await ask();
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("approved");
    expect(h.notifier.requests).toHaveLength(1);
  });

  it("거절: 본인확인 없이 되고 학생은 결제할 수 없다", async () => {
    const token = await requested();
    expect((await decide(token, { decision: "decline", guardianNameConfirm: "김보호" })).body.state).toBe("declined");
    expect((await current()).body).toMatchObject({ status: "declined", approvals: [] });
    expect((await start()).status).toBe(403);
  });
});

describe("동의 유효기간·재사용", () => {
  it("승인 뒤 7일이 지나면 쓸 수 없다", async () => {
    await approved();
    h.setNow(new Date(h.now().getTime() + 7 * DAY - 1));
    expect((await preview()).body.blocker).toBeNull();
    h.setNow(new Date(h.now().getTime() + 1));
    expect((await current()).body).toMatchObject({ status: "expired", approvals: [] });
    expect((await start()).status).toBe(403);
  });

  it("승인이 거절된 결제는 같은 동의로 다시 시도할 수 있다", async () => {
    await approved();
    const first = await ordered();
    h.credits.toss.confirmPlan.push({ type: "error", error: new TossApiError(403, "REJECT_CARD_COMPANY", "거절") });
    expect((await confirm(first)).body.outcome).not.toBe("succeeded");
    expect(h.store.guardians()[0]?.consumedOrderId).toBeNull();
    const second = await ordered();
    expect((await confirm(second)).body.outcome).toBe("succeeded");
  });

  it("같은 동의로 만든 주문 두 건 중 하나만 결제된다", async () => {
    await approved();
    const first = await ordered();
    const second = await ordered();
    // 새 주문이 먼저 만든 주문을 닫는다(SUPERSEDED).
    expect((await confirm(first)).status).toBe(409);
    expect((await confirm(second)).body.outcome).toBe("succeeded");
    expect(h.credits.store.orders.filter((o) => o.status === "paid")).toHaveLength(1);
  });
});

describe("철회", () => {
  it("주문을 만든 뒤 철회하면 승인하지 않고 토스를 부르지 않는다", async () => {
    await approved();
    const orderId = await ordered();
    const revoked = await revoke(h.notifier.lastRevokeToken());
    expect(revoked.status).toBe(200);
    expect(revoked.body).toMatchObject({ state: "revoked", scope: "credit_packs", creditOrderPaid: false });
    const res = await confirm(orderId);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("guardian_consent_required");
    expect(h.credits.toss.confirmCalls).toHaveLength(0);
    expect(h.credits.store.orders[0]).toMatchObject({ status: "failed", failureCode: "GUARDIAN_CONSENT_INVALID" });
  });

  it("결제 뒤 철회하면 기록만 남고 크레딧은 그대로다", async () => {
    await approved();
    expect((await confirm(await ordered())).body.outcome).toBe("succeeded");
    expect((await revoke(h.notifier.lastRevokeToken())).body).toMatchObject({ scope: "credit_packs", creditOrderPaid: true });
    expect((await preview()).body.balance.balance).toBe(320);
  });
});

describe("닫힘", () => {
  it("미성년 충전 스위치가 꺼져 있으면 요청·결제 403, 메일 없음, 본인인증·승인도 열리지 않는다", async () => {
    const token = await requested();
    h.setMinorPaymentOpen(false);
    for (const res of [await ask("credit_10000"), await start()]) {
      expect(res.status).toBe(403);
      expect(res.body.error).toMatchObject({ code: "guardian_consent_required", details: { reason: "guardian_verification_unavailable" } });
    }
    expect(h.notifier.requests).toHaveLength(1);
    expect((await startIdentity(token)).status).toBe(503);
    expect((await decide(token, APPROVE)).status).toBe(403);
    expect((await preview()).body).toMatchObject({ blocker: "guardian_verification_unavailable", guardian: null });
  });

  it("크레딧 충전이 닫히면 보호자 링크는 404", async () => {
    const token = await requested();
    h.credits.store.settings = { ...h.credits.store.settings, enabled: false };
    expect((await view(token)).status).toBe(404);
    expect((await startIdentity(token)).status).toBe(404);
  });

  it("없는 링크·형식이 다른 링크는 404", async () => {
    expect((await view("A".repeat(43))).status).toBe(404);
    expect((await view("bad")).status).toBe(404);
  });

  it("성인은 요청할 수 없고(409), 없는 충전권은 404, 형식 오류는 400", async () => {
    expect((await ask("credit_30000", "tok-adult")).status).toBe(409);
    expect((await ask("nope")).status).toBe(404);
    expect((await ask("credit_30000", "tok-minor", { ...GUARDIAN, email: "x" })).status).toBe(400);
  });

  it("성인으로 만든 주문을 미성년 신고 뒤에 결제하면 막는다", async () => {
    const res = await start(START, "tok-adult");
    const { orderId } = res.body as { orderId: string };
    const order = h.credits.store.orders[0];
    if (!order) throw new Error("order not found");
    h.credits.store.patchOrder(orderId, { userId: USERS["tok-minor"] ?? "" });
    const blocked = await confirm(orderId);
    expect(blocked.status).toBe(403);
    expect(h.credits.toss.confirmCalls).toHaveLength(0);
  });
});
