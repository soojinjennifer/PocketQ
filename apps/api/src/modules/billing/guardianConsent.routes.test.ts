/**
 * 보호자 동의 API 통합 테스트(계획 "테스트 — API 통합" ⑫·⑬). createApp + 실제 라우터, 메모리 저장소, 기록용 발송기, 고정 시계.
 */
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { kst } from "../../test-support/billingFixtures";
import { createHarness, type Harness } from "../../test-support/billingPhase2Harness";

const getUserMock = vi.fn();

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ auth: { getUser: getUserMock } })),
}));

const { GUARDIAN_CANCEL_GUIDE, GUARDIAN_MINOR_CONTRACT_NOTICE } = await import("./guardianConsentService");

let userSeq = 0;
let MINOR = "";
let ADULT = "";
const GUARDIAN_EMAIL = "guardian.parent@example.com";
const STUDENT_EMAIL = "minor.student@example.com";

let h: Harness;
let consoleOutput: string[];

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

beforeEach(() => {
  vi.restoreAllMocks();
  consoleOutput = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      consoleOutput.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "));
    });
  }
  userSeq += 1;
  const n = String(userSeq).padStart(7, "0");
  MINOR = `e${n}-0000-4000-8000-000000000001`;
  ADULT = `f${n}-0000-4000-8000-000000000002`;
  getUserMock.mockReset();
  getUserMock.mockImplementation((token: string) => {
    const id = token === "tok-minor" ? MINOR : token === "tok-adult" ? ADULT : null;
    if (!id) return Promise.resolve({ data: { user: null }, error: { message: "invalid" } });
    return Promise.resolve({ data: { user: { id, created_at: kst("2026-11-20T10:00").toISOString(), user_metadata: {} } }, error: null });
  });
  h = createHarness();
  h.store.addUser(MINOR, { trialEndsAt: kst("2026-11-27T10:00"), email: STUDENT_EMAIL, nickname: "중학생" });
  h.store.addUser(ADULT, { trialEndsAt: kst("2026-11-27T10:00"), email: "adult@example.com" });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const REQUEST_BODY = { guardianName: "김 보호", relation: "mother", email: GUARDIAN_EMAIL };

async function minorRequested(body: Record<string, unknown> = REQUEST_BODY) {
  await request(h.app).post("/api/billing/age-declaration").set(auth("tok-minor")).send({ declaration: "minor_under_19" });
  const res = await request(h.app).post("/api/billing/guardian-consents").set(auth("tok-minor")).send(body);
  expect(res.status).toBe(201);
  return h.notifier.lastConsentToken();
}

function decide(token: string, decision: "approve" | "decline", guardianNameConfirm: string, ip = "203.0.113.1") {
  return request(h.app).post(`/api/guardian-consents/${token}/decision`).set("X-Forwarded-For", ip).send({ decision, guardianNameConfirm });
}

describe("학생 쪽 보호자 동의 요청", () => {
  it("201 pending, 링크는 발송기로만(응답에 토큰 없음), 연락처는 암호화·마스킹", async () => {
    await request(h.app).post("/api/billing/age-declaration").set(auth("tok-minor")).send({ declaration: "minor_under_19" });
    const res = await request(h.app).post("/api/billing/guardian-consents").set(auth("tok-minor")).send(REQUEST_BODY);
    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      status: "pending",
      guardianNameMasked: "김**호",
      contactMasked: `gu${"*".repeat(13)}@example.com`,
      expiresAt: new Date(h.now().getTime() + 7 * 24 * 3600 * 1000).toISOString(),
      resendAvailableAt: new Date(h.now().getTime() + 60_000).toISOString(),
      relation: "mother",
      requestedAt: h.now().toISOString(),
    });
    const token = h.notifier.lastConsentToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(h.notifier.requests[0]).toMatchObject({ to: GUARDIAN_EMAIL, studentNickname: "중학생", link: `https://pocketq.test/guardian-consent/${token}` });
    expect(JSON.stringify(res.body)).not.toContain(token);
    const [row] = h.store.guardians();
    expect(row?.tokenHash).not.toBe(token);
    expect(row?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row?.guardianContactEncrypted.startsWith("v1:")).toBe(true);
    expect(row?.guardianContactEncrypted).not.toContain(GUARDIAN_EMAIL);
    expect(row).toMatchObject({ shownPlanId: "basic_monthly", shownAmount: 27000, shownInterval: "month", termsVersion: "terms-v1.2", sendCount: 1 });

    const current = await request(h.app).get("/api/billing/guardian-consents/current").set(auth("tok-minor"));
    expect(current.body).toMatchObject({ status: "pending", guardianNameMasked: "김**호", contactMasked: res.body.contactMasked });
    expect(current.body).toMatchObject({ relation: "mother", requestedAt: h.now().toISOString() });
    expect(JSON.stringify(current.body)).not.toContain(GUARDIAN_EMAIL);
  });

  it("current: 재발송하면 requestedAt 갱신, none이면 relation·requestedAt 없음, 승인 뒤에도 relation", async () => {
    const none = await request(h.app).get("/api/billing/guardian-consents/current").set(auth("tok-minor"));
    expect(none.body).toEqual({ status: "none" });

    await minorRequested();
    const firstAt = h.now().toISOString();
    h.setNow(new Date(h.now().getTime() + 61_000));
    const resend = await request(h.app).post("/api/billing/guardian-consents").set(auth("tok-minor")).send({ ...REQUEST_BODY, relation: "father" });
    expect(resend.status).toBe(201);
    expect(resend.body).toMatchObject({ relation: "father", requestedAt: h.now().toISOString() });
    const current = await request(h.app).get("/api/billing/guardian-consents/current").set(auth("tok-minor"));
    expect(current.body.relation).toBe("father");
    expect(current.body.requestedAt).toBe(h.now().toISOString());
    expect(current.body.requestedAt).not.toBe(firstAt);

    await decide(h.notifier.lastConsentToken(), "approve", "김 보호");
    const approved = await request(h.app).get("/api/billing/guardian-consents/current").set(auth("tok-minor"));
    expect(approved.body).toMatchObject({ status: "approved", relation: "father", decidedAt: h.now().toISOString() });
    // 승인된 같은 조건 재요청(재사용): relation 채움, requestedAt null
    const again = await request(h.app).post("/api/billing/guardian-consents").set(auth("tok-minor")).send(REQUEST_BODY);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ status: "approved", relation: "father", requestedAt: null });
  });

  it("성인(미성년 아님)이면 409 age_declaration_required", async () => {
    await request(h.app).post("/api/billing/age-declaration").set(auth("tok-adult")).send({ declaration: "adult_19_plus" });
    const res = await request(h.app).post("/api/billing/guardian-consents").set(auth("tok-adult")).send(REQUEST_BODY);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("age_declaration_required");
  });

  it("발송기가 없으면(운영 기본) 503 guardian_notifier_unavailable, 저장 없음", async () => {
    h.notifier.available = false;
    await request(h.app).post("/api/billing/age-declaration").set(auth("tok-minor")).send({ declaration: "minor_under_19" });
    const res = await request(h.app).post("/api/billing/guardian-consents").set(auth("tok-minor")).send(REQUEST_BODY);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("guardian_notifier_unavailable");
    expect(h.store.guardians()).toHaveLength(0);
  });

  it("재발송: 60초 쿨다운 429, 지나면 토큰 재발급(이전 링크 무효), 하루 5회 초과 429", async () => {
    const first = await minorRequested();
    const tooSoon = await request(h.app).post("/api/billing/guardian-consents").set(auth("tok-minor")).send(REQUEST_BODY);
    expect(tooSoon.status).toBe(429);
    expect(tooSoon.body.error.code).toBe("rate_limited");

    for (let i = 2; i <= 5; i += 1) {
      h.setNow(new Date(h.now().getTime() + 61_000));
      const res = await request(h.app).post("/api/billing/guardian-consents").set(auth("tok-minor")).send({ ...REQUEST_BODY, guardianName: "김보호" });
      expect(res.status, `send ${i}`).toBe(201);
    }
    expect(h.store.guardians()).toHaveLength(1);
    expect(h.store.guardians()[0]?.sendCount).toBe(5);
    expect((await request(h.app).get(`/api/guardian-consents/${first}`)).status).toBe(404);
    expect((await request(h.app).get(`/api/guardian-consents/${h.notifier.lastConsentToken()}`)).status).toBe(200);

    h.setNow(new Date(h.now().getTime() + 61_000));
    const sixth = await request(h.app).post("/api/billing/guardian-consents").set(auth("tok-minor")).send(REQUEST_BODY);
    expect(sixth.status).toBe(429);
  });

  it("검증: 이름 31자·잘못된 관계·이메일 형식 → 400", async () => {
    await request(h.app).post("/api/billing/age-declaration").set(auth("tok-minor")).send({ declaration: "minor_under_19" });
    for (const body of [
      { ...REQUEST_BODY, guardianName: "가".repeat(31) },
      { ...REQUEST_BODY, relation: "uncle" },
      { ...REQUEST_BODY, email: "not-an-email" },
    ]) {
      expect((await request(h.app).post("/api/billing/guardian-consents").set(auth("tok-minor")).send(body)).status).toBe(400);
    }
  });
});

describe("⑫ 보호자 공개 링크", () => {
  it("조회: 결제 조건과 마스킹 정보만, 전체 이메일 없음, no-store·no-referrer", async () => {
    const token = await minorRequested();
    const res = await request(h.app).get(`/api/guardian-consents/${token}`);
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
    expect(res.body).toEqual({
      state: "pending",
      scope: "subscription",
      service: "수풀잉",
      studentNickname: "중학생",
      studentEmailMasked: `mi${"*".repeat(11)}@example.com`,
      plan: { name: "Basic", amount: 27000, interval: "month" },
      paymentMethods: ["card", "app_store"],
      cancelGuide: GUARDIAN_CANCEL_GUIDE,
      refundNotice: "결제 후 7일 안에 이용 기록이 없으면 전액 환불해요.",
      refundPolicyUrl: "https://pocketq.test/refund",
      termsVersion: "terms-v1.2",
      minorContractNotice: GUARDIAN_MINOR_CONTRACT_NOTICE,
      guardianNameMasked: "김**호",
      // 본인확인이 필요하지 않으면(미성년 Basic 닫힘·하네스 기본) 포트원 공개값을 싣지 않는다.
      identity: { required: false, verified: false },
    });
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(STUDENT_EMAIL);
    expect(text).not.toContain(GUARDIAN_EMAIL);
    expect(res.body).not.toHaveProperty("decidedAt");
    expect(res.body).not.toHaveProperty("revokedAt");
    expect(res.body).not.toHaveProperty("relation");
  });

  it("탈퇴한 학생의 철회 링크는 없는 링크(404) — 동의 상태를 바꾸지 않는다(stage QA 2026-12-20)", async () => {
    const token = await minorRequested();
    await decide(token, "approve", "김보호");
    const revokeToken = h.notifier.lastRevokeToken();
    h.store.deleteUser(MINOR);
    const res = await request(h.app).post(`/api/guardian-consents/${revokeToken}/revoke`);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("guardian_token_invalid");
    expect(h.store.guardians()[0]?.status).toBe("approved");
  });

  it("조회: approved·declined는 decidedAt, revoked는 revokedAt도 — 이메일·토큰·IP 없음", async () => {
    const token = await minorRequested();
    await decide(token, "approve", "김보호", "203.0.113.55");
    const approvedAt = h.now().toISOString();
    const approved = await request(h.app).get(`/api/guardian-consents/${token}`);
    expect(approved.body).toMatchObject({ state: "approved", decidedAt: approvedAt });
    expect(approved.body).not.toHaveProperty("revokedAt");
    expect(approved.body).not.toHaveProperty("revokeToken");

    const revokeToken = h.notifier.lastRevokeToken();
    h.setNow(new Date(h.now().getTime() + 5 * 60_000));
    await request(h.app).post(`/api/guardian-consents/${revokeToken}/revoke`);
    const revoked = await request(h.app).get(`/api/guardian-consents/${token}`);
    expect(revoked.body).toMatchObject({ state: "revoked", decidedAt: approvedAt, revokedAt: h.now().toISOString() });
    const text = JSON.stringify(revoked.body);
    for (const secret of [STUDENT_EMAIL, GUARDIAN_EMAIL, token, revokeToken, "203.0.113.55"]) expect(text).not.toContain(secret);
  });

  it("조회: declined는 decidedAt만", async () => {
    const token = await minorRequested();
    await decide(token, "decline", "김보호");
    const res = await request(h.app).get(`/api/guardian-consents/${token}`);
    expect(res.body).toMatchObject({ state: "declined", decidedAt: h.now().toISOString() });
    expect(res.body).not.toHaveProperty("revokedAt");
  });

  it("잘못된 토큰 404, 형식이 다른 토큰도 404", async () => {
    await minorRequested();
    expect((await request(h.app).get(`/api/guardian-consents/${"Z".repeat(43)}`)).status).toBe(404);
    const short = await request(h.app).get("/api/guardian-consents/short");
    expect(short.status).toBe(404);
    expect(short.body.error.code).toBe("guardian_token_invalid");
  });

  it("만료(7일) → 410, 학생 현재 상태 expired", async () => {
    const token = await minorRequested();
    h.setNow(new Date(h.now().getTime() + 7 * 24 * 3600 * 1000 + 1));
    const res = await request(h.app).get(`/api/guardian-consents/${token}`);
    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe("guardian_token_expired");
    expect((await decide(token, "approve", "김보호")).status).toBe(410);
    const current = await request(h.app).get("/api/billing/guardian-consents/current").set(auth("tok-minor"));
    expect(current.body.status).toBe("expired");
  });

  it("이름 대조(공백 정규화) — 4회 틀리면 400 남은 횟수, 5회째 만료 410", async () => {
    const token = await minorRequested();
    for (let i = 1; i <= 4; i += 1) {
      const res = await decide(token, "approve", "이보호");
      expect(res.status).toBe(400);
      expect(res.body.error.details).toEqual({ remainingAttempts: 5 - i });
    }
    const fifth = await decide(token, "approve", "이보호");
    expect(fifth.status).toBe(410);
    expect(h.store.guardians()[0]?.status).toBe("expired");
    expect((await decide(token, "approve", "김보호")).status).toBe(410);
  });

  it("LOW-1 병렬 오답 30건 → 하나씩 세어 5회째 만료(400 4건, 나머지 410)", async () => {
    // IP 제한(20회/10분)과 분리하려고 요청마다 다른 IP(trust proxy 1홉)
    h = createHarness({ trustProxyHops: 1 });
    h.store.addUser(MINOR, { trialEndsAt: kst("2026-11-27T10:00"), email: STUDENT_EMAIL, nickname: "중학생" });
    const token = await minorRequested();
    const responses = await Promise.all(Array.from({ length: 30 }, (_, i) => decide(token, "approve", "이보호", `198.51.100.${i + 1}`)));
    const statuses = responses.map((r) => r.status);
    expect(statuses.filter((code) => code === 400)).toHaveLength(4);
    expect(statuses.filter((code) => code === 410)).toHaveLength(26);
    expect(h.store.guardians()[0]).toMatchObject({ status: "expired", nameAttempts: 5 });
  });

  it("승인 → 같은 조건으로 결제 가능, 동의 기록 연결 / 토큰 재사용 409 / 철회 → cancel_scheduled", async () => {
    const token = await minorRequested();
    const approved = await decide(token, "approve", " 김보호 ");
    expect(approved.status).toBe(200);
    const revokeToken = h.notifier.lastRevokeToken();
    expect(revokeToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // Q-16 A안: 승인 응답에만 메일과 같은 철회 토큰이 한 번 실린다.
    expect(approved.body).toEqual({ state: "approved", revokeAvailable: true, decidedAt: h.now().toISOString(), revokeToken });
    expect(approved.headers["cache-control"]).toBe("no-store");
    expect(approved.headers["referrer-policy"]).toBe("no-referrer");
    expect(h.notifier.receipts[0]).toMatchObject({ to: GUARDIAN_EMAIL, decision: "approved", revokeLink: `https://pocketq.test/guardian-consent/revoke/${revokeToken}` });
    expect(JSON.stringify(h.store.guardians())).not.toContain(revokeToken);
    expect(h.store.guardians()[0]?.revokeTokenHash).toMatch(/^[0-9a-f]{64}$/);

    const reused = await decide(token, "decline", "김보호");
    expect(reused.status).toBe(409);
    expect(reused.body.error.details).toEqual({ state: "approved" });
    expect(JSON.stringify(reused.body)).not.toContain(revokeToken);
    const reread = await request(h.app).get(`/api/guardian-consents/${token}`);
    expect(reread.body.state).toBe("approved");
    expect(JSON.stringify(reread.body)).not.toContain(revokeToken);

    // 승인된 같은 조건이면 다시 요청해도 200 approved(재사용)
    const again = await request(h.app).post("/api/billing/guardian-consents").set(auth("tok-minor")).send(REQUEST_BODY);
    expect(again.status).toBe(200);
    expect(again.body.status).toBe("approved");

    const preview = await request(h.app).get("/api/billing/checkout-preview").set(auth("tok-minor"));
    expect(preview.body.blocker).toBeNull();
    const start = await request(h.app)
      .post("/api/billing/checkout/start")
      .set(auth("tok-minor"))
      .send({ planId: "basic_monthly", agreeRecurring: true, agreeTermsRefund: true, shownNextBillingDate: "2027-02-10" });
    expect(start.status).toBe(200);
    const { checkoutId, customerKey } = start.body as { checkoutId: string; customerKey: string };
    expect(h.store.consents()[0]?.guardianConsentId).toBe(h.store.guardians()[0]?.id);
    const done = await request(h.app)
      .post("/api/billing/checkout/confirm")
      .set(auth("tok-minor"))
      .send({ checkoutId, authKey: "auth-key-minor-RAW", customerKey });
    expect(done.body.outcome).toBe("succeeded");

    const revoked = await request(h.app).post(`/api/guardian-consents/${revokeToken}/revoke`);
    expect(revoked.status).toBe(200);
    expect(revoked.body).toEqual({ state: "revoked", scope: "subscription", provider: "toss", usableUntil: "2027-02-10T15:00:00.000Z", revokedAt: h.now().toISOString() });
    expect(JSON.stringify(revoked.body)).not.toContain(revokeToken);
    expect(h.store.subscriptions()[0]).toMatchObject({ status: "cancel_scheduled", nextBillingAt: null });
    const rerevoked = await request(h.app).post(`/api/guardian-consents/${revokeToken}/revoke`);
    expect(rerevoked.status).toBe(409);
    expect(rerevoked.body.error.details).toEqual({ state: "revoked" });
    expect(rerevoked.body).not.toHaveProperty("revokedAt");
    // 동의 토큰으로는 철회할 수 없다(토큰 종류가 다름)
    expect((await request(h.app).post(`/api/guardian-consents/${token}/revoke`)).status).toBe(404);
    // 철회 뒤에는 다시 결제할 수 없다
    const status = await request(h.app).get("/api/billing/guardian-consents/current").set(auth("tok-minor"));
    expect(status.body.status).toBe("revoked");
  });

  it("철회 시 incomplete 구독은 expired(F11)", async () => {
    const token = await minorRequested();
    await decide(token, "approve", "김보호");
    const revokeToken = h.notifier.lastRevokeToken();
    const start = await request(h.app)
      .post("/api/billing/checkout/start")
      .set(auth("tok-minor"))
      .send({ planId: "basic_monthly", agreeRecurring: true, agreeTermsRefund: true, shownNextBillingDate: "2027-02-10" });
    const { checkoutId, customerKey } = start.body as { checkoutId: string; customerKey: string };
    h.toss.queueCharge({ type: "decline" });
    await request(h.app).post("/api/billing/checkout/confirm").set(auth("tok-minor")).send({ checkoutId, authKey: "auth-key-minor-2", customerKey });
    expect(h.store.subscriptions()[0]?.status).toBe("incomplete");
    const revoked = await request(h.app).post(`/api/guardian-consents/${revokeToken}/revoke`);
    expect(revoked.body).toEqual({ state: "revoked", scope: "subscription", provider: "toss", revokedAt: h.now().toISOString() });
    expect(h.store.subscriptions()[0]?.status).toBe("expired");
  });

  it("거절 → declined, 철회 링크 없음", async () => {
    const token = await minorRequested();
    const res = await decide(token, "decline", "김보호");
    expect(res.body).toEqual({ state: "declined", revokeAvailable: false, decidedAt: h.now().toISOString() });
    expect(res.body).not.toHaveProperty("revokeToken");
    expect(h.notifier.receipts[0]).toEqual({ to: GUARDIAN_EMAIL, scope: "subscription", decision: "declined" });
  });

  it("IP당 10분 20회 — 21번째 429(trust proxy 설정 시 X-Forwarded-For 기준)", async () => {
    h = createHarness({ trustProxyHops: 1 });
    const token = "Q".repeat(43);
    for (let i = 0; i < 20; i += 1) {
      expect((await request(h.app).get(`/api/guardian-consents/${token}`).set("X-Forwarded-For", "198.51.100.7")).status).toBe(404);
    }
    const limited = await request(h.app).get(`/api/guardian-consents/${token}`).set("X-Forwarded-For", "198.51.100.7");
    expect(limited.status).toBe(429);
    expect(limited.headers["cache-control"]).toBe("no-store");
    // 다른 IP는 영향 없음
    expect((await request(h.app).get(`/api/guardian-consents/${token}`).set("X-Forwarded-For", "198.51.100.8")).status).toBe(404);
  });

  it("⑬ 보호자 흐름 전체의 console 출력에 토큰·철회 토큰·보호자 이메일 원문이 없다", async () => {
    const token = await minorRequested();
    await decide(token, "approve", "틀린이름");
    await decide(token, "approve", "김보호");
    const revokeToken = h.notifier.lastRevokeToken();
    await request(h.app).post(`/api/guardian-consents/${revokeToken}/revoke`);
    const joined = consoleOutput.join("\n");
    expect(joined).not.toContain(token);
    expect(joined).not.toContain(revokeToken);
    expect(joined).not.toContain(GUARDIAN_EMAIL);
  });

  it("⑬-2 승인 응답의 revokeToken은 console·ops 알림 어디에도 남지 않는다(메일 실패 경로 포함)", async () => {
    const token = await minorRequested();
    vi.spyOn(h.notifier, "sendDecisionReceipt").mockRejectedValueOnce(new Error("mail down"));
    const approved = await decide(token, "approve", "김보호");
    expect(approved.status).toBe(200);
    const issued = approved.body.revokeToken as string;
    expect(issued).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(approved.body.revokeAvailable).toBe(false);
    const joined = consoleOutput.join("\n");
    expect(joined).not.toContain(issued);
    expect(joined).not.toContain(token);
    // 응답으로 받은 토큰으로 실제 철회된다(메일을 못 받았어도 그 자리에서 철회 가능)
    expect((await request(h.app).post(`/api/guardian-consents/${issued}/revoke`)).status).toBe(200);
  });

  it("승인 응답 본문의 revokeToken은 서버 로그·알림 payload에 쓰이지 않는다(승인 흐름 전체 console 스파이)", async () => {
    const token = await minorRequested();
    const approved = await decide(token, "approve", "김보호");
    const issued = approved.body.revokeToken as string;
    await request(h.app).post(`/api/guardian-consents/${issued}/revoke`);
    await request(h.app).post(`/api/guardian-consents/${issued}/revoke`); // 409 에러 경로
    expect(consoleOutput.join("\n")).not.toContain(issued);
  });
});

describe("정책 2026-12 P1b — 보호자 결정·철회의 consent_events, IP·UA 저장 0", () => {
  it("승인 → guardian_payment agree 1건(보호자 참조 = guardian_consents.id, 이름·연락처 없음), 철회 → withdraw 1건", async () => {
    const token = await minorRequested();
    const approved = await request(h.app)
      .post(`/api/guardian-consents/${token}/decision`)
      .set("X-Forwarded-For", "203.0.113.9")
      .set("User-Agent", "GuardianBrowser/1.0")
      .send({ decision: "approve", guardianNameConfirm: "김보호" });
    expect(approved.status).toBe(200);
    const guardianId = h.store.guardians()[0]?.id ?? "";
    expect(h.consent.events.map((e) => [e.consentType, e.action, e.actorType, e.subjectUserId, e.guardianReference, e.retentionClass, e.idempotencyKey])).toEqual([
      ["guardian_payment", "agree", "guardian", MINOR, guardianId, "transaction_5y", `guardian:${guardianId}:approve`],
    ]);
    const serialized = JSON.stringify(h.consent.events);
    for (const secret of ["김보호", "김 보호", GUARDIAN_EMAIL, "203.0.113.9", "GuardianBrowser"]) expect(serialized).not.toContain(secret);
    expect(h.store.guardians()[0]).toMatchObject({ decidedIp: null });

    const revoked = await request(h.app).post(`/api/guardian-consents/${h.notifier.lastRevokeToken()}/revoke`).set("User-Agent", "GuardianBrowser/1.0");
    expect(revoked.status).toBe(200);
    expect(h.consent.events.map((e) => [e.action, e.idempotencyKey])).toEqual([
      ["agree", `guardian:${guardianId}:approve`],
      ["withdraw", `guardian:${guardianId}:withdraw`],
    ]);
  });

  it("거절 → decline 1건 / 기록 실패해도 결정은 적용(billing-alert consent_record_failed)", async () => {
    const token = await minorRequested();
    vi.spyOn(h.consent, "insertEvents").mockRejectedValueOnce(new Error("db down"));
    const res = await decide(token, "decline", "김보호");
    expect(res.status).toBe(200);
    expect(res.body.state).toBe("declined");
    expect(h.store.guardians()[0]?.status).toBe("declined");
    expect(consoleOutput.some((line) => line.includes("[billing-alert]") && line.includes("consent_record_failed"))).toBe(true);
  });

  it("테이블 없음 → 경고만 남기고 결정 진행", async () => {
    const token = await minorRequested();
    h.consent.missingTable = true;
    const res = await decide(token, "decline", "김보호");
    expect(res.status).toBe(200);
    expect(consoleOutput.some((line) => line.includes("consent_events 테이블이 없어"))).toBe(true);
    expect(consoleOutput.some((line) => line.includes("consent_record_failed"))).toBe(false);
  });
});
