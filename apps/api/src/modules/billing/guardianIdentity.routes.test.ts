/**
 * 보호자 본인확인(포트원 V2 본인인증, KG이니시스 통합인증) 통합 테스트 — 2026-12-24 오너 결정 D1~D11.
 * 실제 createApp + 실제 라우터, 메모리 저장소, 가짜 포트원 조회(`h.identityVerifier`), 고정 시계.
 * 하네스 기본은 본인확인 불필요(예전 흐름)라 여기서는 `setGuardianIdentityRequired(true)`로 연다(운영: 미성년 Basic 열림 = 본인확인 필요).
 */
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IdentityVerificationError } from "../../infrastructure/identity/identityVerifier";
import { redactPathForLog } from "../../middleware/error-handler";
import { kst } from "../../test-support/billingFixtures";
import {
  createHarness,
  TEST_CRON_SECRET,
  TEST_PORTONE_CHANNEL_KEY,
  TEST_PORTONE_STORE_ID,
  type Harness,
} from "../../test-support/billingPhase2Harness";

const getUserMock = vi.fn();

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ auth: { getUser: getUserMock } })),
}));

const ID_PATTERN = /^gv_[0-9a-f]{32}$/;
const MINUTE = 60_000;

let userSeq = 0;
let USERS: Record<string, string> = {};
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
  USERS = {
    "tok-minor": `c${n}-0000-4000-8000-0000000000c1`,
    "tok-minor2": `d${n}-0000-4000-8000-0000000000d2`,
  };
  getUserMock.mockReset();
  getUserMock.mockImplementation((token: string) => {
    const id = USERS[token];
    if (!id) return Promise.resolve({ data: { user: null }, error: { message: "invalid" } });
    return Promise.resolve({ data: { user: { id, created_at: kst("2026-11-20T10:00").toISOString(), user_metadata: {} } }, error: null });
  });
  h = createHarness({ now: kst("2027-01-15T14:00") });
  for (const id of Object.values(USERS)) h.store.addUser(id, { trialEndsAt: kst("2027-01-10T10:00"), email: "student@example.com", nickname: "학생" });
  h.setGuardianIdentityRequired(true);
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function requestConsent(token = "tok-minor"): Promise<string> {
  await request(h.app).post("/api/billing/age-declaration").set(auth(token)).send({ declaration: "minor_under_19" });
  const res = await request(h.app)
    .post("/api/billing/guardian-consents")
    .set(auth(token))
    .send({ guardianName: "김보호", relation: "mother", email: "guardian@example.com" });
  expect(res.status).toBe(201);
  return h.notifier.lastConsentToken();
}

function start(consentToken: string) {
  return request(h.app).post(`/api/guardian-consents/${consentToken}/identity-verification`);
}

function complete(identityVerificationId: string) {
  return request(h.app).post(`/api/guardian-identity-verifications/${identityVerificationId}/complete`);
}

function view(consentToken: string) {
  return request(h.app).get(`/api/guardian-consents/${consentToken}`);
}

function decide(consentToken: string, body: Record<string, unknown>) {
  return request(h.app).post(`/api/guardian-consents/${consentToken}/decision`).send(body);
}

const APPROVE = { decision: "approve", guardianNameConfirm: "김보호", guardianRelationshipConfirmed: true };

async function startedId(consentToken: string): Promise<string> {
  const res = await start(consentToken);
  expect(res.status).toBe(200);
  return (res.body as { identityVerificationId: string }).identityVerificationId;
}

async function verify(consentToken: string, isAdult: boolean | null = true, nameMatches: boolean | null = true): Promise<string> {
  const id = await startedId(consentToken);
  h.identityVerifier.setResult(id, { verified: true, referenceId: id, isAdult, nameMatches });
  return id;
}

function guardianRow(userKey = "tok-minor") {
  const row = h.store.guardians().find((g) => g.userId === USERS[userKey] && g.status === "pending") ?? h.store.guardians().find((g) => g.userId === USERS[userKey]);
  if (!row) throw new Error("guardian row not found");
  return row;
}

describe("조회: identity 상태", () => {
  it("본인확인이 필요하면 required·verified와 포트원 공개값(storeId·channelKey)을 싣는다", async () => {
    const token = await requestConsent();
    const res = await view(token);
    expect(res.status).toBe(200);
    expect(res.body.identity).toEqual({ required: true, verified: false, storeId: TEST_PORTONE_STORE_ID, channelKey: TEST_PORTONE_CHANNEL_KEY });
  });

  it("필요 없으면(env off와 같은 하네스 상태) 공개값을 싣지 않는다", async () => {
    const token = await requestConsent();
    h.setGuardianIdentityRequired(false);
    expect((await view(token)).body.identity).toEqual({ required: false, verified: false });
  });
});

describe("시작 → 완료 → 승인", () => {
  it("전체 흐름: id 발급(gv_ + 128비트 hex), 포트원 재조회, 관계 확인 후 승인, 동의 이력에 방법·참조 id만", async () => {
    const token = await requestConsent();
    const started = await start(token);
    expect(started.status).toBe(200);
    expect(started.headers["cache-control"]).toBe("no-store");
    expect(started.headers["referrer-policy"]).toBe("no-referrer");
    const id = (started.body as { identityVerificationId: string }).identityVerificationId;
    expect(started.body).toEqual({ identityVerificationId: id, storeId: TEST_PORTONE_STORE_ID, channelKey: TEST_PORTONE_CHANNEL_KEY });
    expect(id).toMatch(ID_PATTERN);

    h.identityVerifier.setResult(id, { verified: true, referenceId: id, isAdult: true, nameMatches: true });
    const done = await complete(id);
    expect(done.status).toBe(200);
    expect(done.headers["cache-control"]).toBe("no-store");
    expect(done.body).toEqual({ verified: true, verifiedAt: h.now().toISOString() });
    expect(h.identityVerifier.calls).toEqual([id]);
    expect(h.identityVerifier.expectedNames).toEqual(["김보호"]);
    expect((await view(token)).body.identity).toMatchObject({ required: true, verified: true });

    // 관계 확인 없이 승인 → 403(이름 시도 횟수는 쓰지 않는다).
    const noRelation = await decide(token, { decision: "approve", guardianNameConfirm: "김보호" });
    expect(noRelation.status).toBe(403);
    expect(noRelation.body.error).toMatchObject({ code: "guardian_identity_required", details: { reason: "relationship_not_confirmed" } });
    expect(guardianRow().nameAttempts).toBe(0);

    const approved = await decide(token, APPROVE);
    expect(approved.status).toBe(200);
    expect(approved.body.state).toBe("approved");

    const row = guardianRow();
    expect(row.identityVerificationId).toBe(id);
    expect(row.identityVerifiedAt?.toISOString()).toBe(h.now().toISOString());
    expect(row.identityVerificationMethod).toBe("portone_kg_inicis_unified");
    const event = h.consent.events.find((e) => e.consentType === "guardian_payment" && e.action === "agree");
    expect(event).toMatchObject({ verificationMethod: "portone_kg_inicis_unified", verificationReference: id, guardianReference: row.id });

    // 본인확인을 거친 동의로는 새 결제가 열린다.
    expect((await request(h.app).get("/api/billing/checkout-preview").set(auth("tok-minor"))).body.blocker).toBeNull();
  });

  it("본인확인 없이 승인하면 403 identity_not_verified, 상태·이름 시도 횟수 그대로", async () => {
    const token = await requestConsent();
    const res = await decide(token, APPROVE);
    expect(res.status).toBe(403);
    expect(res.body.error).toMatchObject({ code: "guardian_identity_required", details: { reason: "identity_not_verified" } });
    expect(guardianRow().status).toBe("pending");
    expect(guardianRow().nameAttempts).toBe(0);
    // 시작만 하고 완료하지 않아도 마찬가지.
    await startedId(token);
    expect((await decide(token, APPROVE)).status).toBe(403);
  });

  it("거절은 본인확인 없이 된다(D9)", async () => {
    const token = await requestConsent();
    const res = await decide(token, { decision: "decline", guardianNameConfirm: "김보호" });
    expect(res.status).toBe(200);
    expect(res.body.state).toBe("declined");
  });

  it("관계 확인 값은 true만 받는다(false는 400)", async () => {
    const token = await requestConsent();
    expect((await decide(token, { ...APPROVE, guardianRelationshipConfirmed: false })).status).toBe(400);
  });
});

describe("완료 검증", () => {
  it("같은 id 재사용: 완료 뒤 다시 완료 409, 완료 뒤 다시 시작 409", async () => {
    const token = await requestConsent();
    const id = await verify(token);
    expect((await complete(id)).status).toBe(200);
    const again = await complete(id);
    expect(again.status).toBe(409);
    expect(again.body.error).toMatchObject({ code: "conflict", details: { reason: "identity_already_verified" } });
    const restart = await start(token);
    expect(restart.status).toBe(409);
    expect(restart.body.error.details).toEqual({ reason: "identity_already_verified" });
    expect(h.identityVerifier.calls).toEqual([id]);
  });

  it("다시 시작하면 이전 id는 무효(404), 새 id만 완료된다", async () => {
    const token = await requestConsent();
    const first = await verify(token);
    const second = await verify(token);
    expect(second).not.toBe(first);
    expect((await complete(first)).status).toBe(404);
    expect((await complete(second)).status).toBe(200);
  });

  it("다른 동의의 id: 그 동의만 확인되고 이 동의는 그대로 미확인", async () => {
    const tokenA = await requestConsent("tok-minor");
    const tokenB = await requestConsent("tok-minor2");
    const idB = await verify(tokenB);
    expect((await complete(idB)).status).toBe(200);
    expect((await view(tokenA)).body.identity.verified).toBe(false);
    expect((await view(tokenB)).body.identity.verified).toBe(true);
    expect((await decide(tokenA, APPROVE)).status).toBe(403);
  });

  it("포트원 결과 id가 요청 id와 다르거나 VERIFIED가 아니면 409 identity_not_verified", async () => {
    const token = await requestConsent();
    const id = await startedId(token);
    h.identityVerifier.setResult(id, { verified: true, referenceId: "gv_other", isAdult: true, nameMatches: true });
    expect((await complete(id)).body.error).toMatchObject({ code: "identity_not_verified" });
    h.identityVerifier.setResult(id, { verified: false, referenceId: null, isAdult: null, nameMatches: null });
    const res = await complete(id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("identity_not_verified");
    expect(guardianRow().identityVerifiedAt).toBeNull();
  });

  it("포트원에 없는 id(미완료)도 409 identity_not_verified", async () => {
    const token = await requestConsent();
    const id = await startedId(token);
    const res = await complete(id);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: "identity_not_verified", details: { reason: "not_found" } });
  });

  it("30분이 지나면 410 identity_verification_expired(포트원을 부르지 않는다), 다시 시작하면 된다", async () => {
    const token = await requestConsent();
    const id = await verify(token);
    h.setNow(new Date(h.now().getTime() + 30 * MINUTE + 1));
    const res = await complete(id);
    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe("identity_verification_expired");
    expect(h.identityVerifier.calls).toEqual([]);
    const next = await verify(token);
    expect((await complete(next)).status).toBe(200);
  });

  it("30분 정각은 아직 유효", async () => {
    const token = await requestConsent();
    const id = await verify(token);
    h.setNow(new Date(h.now().getTime() + 30 * MINUTE));
    expect((await complete(id)).status).toBe(200);
  });

  it("미성년 보호자(만 19세 미만)는 403 guardian_not_adult, 기록하지 않는다. 생년월일을 못 읽으면 409", async () => {
    const token = await requestConsent();
    const id = await verify(token, false);
    const res = await complete(id);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("guardian_not_adult");
    expect(guardianRow().identityVerifiedAt).toBeNull();

    const unknown = await verify(token, null);
    const res2 = await complete(unknown);
    expect(res2.status).toBe(409);
    expect(res2.body.error).toMatchObject({ code: "identity_not_verified", details: { reason: "birth_date_unreadable" } });
    expect((await decide(token, APPROVE)).status).toBe(403);
  });

  it("본인인증 이름이 학생이 적은 보호자 이름과 다르면 403 guardian_name_mismatch, 기록하지 않는다. 다시 시작해 맞는 사람이 인증하면 된다", async () => {
    const token = await requestConsent();
    const res = await complete(await verify(token, true, false));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("guardian_name_mismatch");
    expect(guardianRow().identityVerifiedAt).toBeNull();
    expect((await decide(token, APPROVE)).status).toBe(403);
    // 응답·로그에 이름을 싣지 않는다.
    expect(JSON.stringify(res.body) + consoleOutput.join("\n")).not.toContain("김보호");

    expect((await complete(await verify(token))).status).toBe(200);
    expect((await decide(token, APPROVE)).status).toBe(200);
  });

  it("본인인증 이름을 읽지 못하면 409 identity_not_verified(name_unreadable), 기록하지 않는다", async () => {
    const token = await requestConsent();
    const res = await complete(await verify(token, true, null));
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: "identity_not_verified", details: { reason: "name_unreadable" } });
    expect(guardianRow().identityVerifiedAt).toBeNull();
  });

  it("포트원 장애는 503 identity_verification_unavailable, 기록 없음, 로그·알림에 id·시크릿 없음", async () => {
    const token = await requestConsent();
    const id = await startedId(token);
    vi.spyOn(h.identityVerifier, "verify").mockRejectedValueOnce(new IdentityVerificationError("provider", 502));
    const res = await complete(id);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("identity_verification_unavailable");
    expect(guardianRow().identityVerifiedAt).toBeNull();
    const logs = consoleOutput.join("\n");
    expect(logs).toContain("guardian_identity_provider_failed");
    expect(logs).not.toContain(id);
    expect(logs).not.toContain(token);
    // 다시 시도하면 된다(같은 id, 30분 안).
    h.identityVerifier.setResult(id, { verified: true, referenceId: id, isAdult: true, nameMatches: true });
    expect((await complete(id)).status).toBe(200);
  });

  it("포트원 인증 오류는 critical 설정 알림", async () => {
    const token = await requestConsent();
    const id = await startedId(token);
    vi.spyOn(h.identityVerifier, "verify").mockRejectedValueOnce(new IdentityVerificationError("auth", 401));
    expect((await complete(id)).status).toBe(503);
    expect(consoleOutput.join("\n")).toContain("guardian_identity_config_invalid");
  });

  it("id 모양이 틀리면 400(포트원을 부르지 않는다), 모양만 맞고 없는 id는 404", async () => {
    expect((await complete("not-an-id")).status).toBe(400);
    expect((await complete(`gv_${"A".repeat(32)}`)).status).toBe(400);
    const missing = await complete(`gv_${"0".repeat(32)}`);
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe("guardian_token_invalid");
    expect(h.identityVerifier.calls).toEqual([]);
  });

  it("결정된 동의의 id는 409(이미 처리된 링크)", async () => {
    const token = await requestConsent();
    const id = await verify(token);
    expect((await decide(token, { decision: "decline", guardianNameConfirm: "김보호" })).status).toBe(200);
    const res = await complete(id);
    expect(res.status).toBe(409);
    expect(res.body.error.details).toEqual({ state: "declined" });
  });
});

describe("시작 제한", () => {
  it("동의 1건당 KST 하루 5회, 6회째 429, 다음 날(KST 자정 뒤) 다시 된다", async () => {
    const token = await requestConsent();
    for (let i = 0; i < 5; i += 1) expect((await start(token)).status).toBe(200);
    const sixth = await start(token);
    expect(sixth.status).toBe(429);
    expect(sixth.body.error.code).toBe("rate_limited");
    h.setNow(kst("2027-01-16T00:00"));
    expect((await start(token)).status).toBe(200);
  });

  it("재발송해도 하루 시작 횟수는 남는다", async () => {
    const token = await requestConsent();
    for (let i = 0; i < 5; i += 1) await start(token);
    h.setNow(new Date(h.now().getTime() + 2 * MINUTE));
    const newToken = await requestConsent();
    expect(newToken).not.toBe(token);
    expect((await start(newToken)).status).toBe(429);
  });

  it("결정된 링크는 409, 없는 링크 404", async () => {
    const token = await requestConsent();
    await decide(token, { decision: "decline", guardianNameConfirm: "김보호" });
    expect((await start(token)).status).toBe(409);
    expect((await start("x".repeat(43))).status).toBe(404);
  });

  it("본인확인이 필요 없으면(미성년 Basic 닫힘) 시작 503", async () => {
    const token = await requestConsent();
    h.setGuardianIdentityRequired(false);
    const res = await start(token);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("identity_verification_unavailable");
  });

  it("결제가 닫혀 있으면 시작·완료 모두 404(조회·결정과 같은 게이트)", async () => {
    const token = await requestConsent();
    const id = await verify(token);
    h.store.setCheckoutSettings(null);
    expect((await start(token)).status).toBe(404);
    expect((await complete(id)).status).toBe(404);
  });
});

describe("재발송·만료 초기화", () => {
  it("본인확인 뒤 학생이 재발송하면 새 링크는 미확인, 이전 id는 무효", async () => {
    const token = await requestConsent();
    const id = await verify(token);
    expect((await complete(id)).status).toBe(200);
    h.setNow(new Date(h.now().getTime() + 2 * MINUTE));
    const newToken = await requestConsent();
    expect((await view(newToken)).body.identity.verified).toBe(false);
    expect(guardianRow().identityVerificationId).toBeNull();
    expect(guardianRow().identityVerifiedAt).toBeNull();
    expect((await complete(id)).status).toBe(404);
    expect((await decide(newToken, APPROVE)).status).toBe(403);
  });

  it("링크가 만료되면 완료는 410(토큰 만료)", async () => {
    const token = await requestConsent();
    const id = await verify(token);
    h.setNow(new Date(h.now().getTime() + 8 * 24 * 60 * MINUTE));
    const res = await complete(id);
    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe("guardian_token_expired");
    const row = h.store.guardians().find((g) => g.userId === USERS["tok-minor"]);
    expect(row?.status).toBe("expired");
    expect(row?.identityVerificationId).toBeNull();
  });
});

describe("예전(본인확인 없는) 승인 동의 — D5", () => {
  async function legacyApprove() {
    h.setGuardianIdentityRequired(false);
    const token = await requestConsent();
    expect((await decide(token, { decision: "approve", guardianNameConfirm: "김보호" })).status).toBe(200);
    h.setGuardianIdentityRequired(true);
  }

  function checkoutStart() {
    return request(h.app)
      .post("/api/billing/checkout/start")
      .set(auth("tok-minor"))
      .send({ planId: "basic_monthly", agreeRecurring: true, agreeTermsRefund: true, shownNextBillingDate: "2027-02-15" });
  }

  it("본인확인이 필요해지면 새 결제에 쓰지 않는다: preview guardian_consent_required, start 403, 동의 요청은 새로 보낸다", async () => {
    await legacyApprove();
    expect((await request(h.app).get("/api/billing/checkout-preview").set(auth("tok-minor"))).body.blocker).toBe("guardian_consent_required");
    const started = await checkoutStart();
    expect(started.status).toBe(403);
    expect(started.body.error.code).toBe("guardian_consent_required");
    const again = await request(h.app)
      .post("/api/billing/guardian-consents")
      .set(auth("tok-minor"))
      .send({ guardianName: "김보호", relation: "mother", email: "guardian@example.com" });
    expect(again.status).toBe(201);
    expect(again.body.status).toBe("pending");
  });

  it("정기 갱신은 그대로 — 예전 동의로 구독한 미성년의 갱신 청구는 계속된다", async () => {
    h.setGuardianIdentityRequired(false);
    const token = await requestConsent();
    await decide(token, { decision: "approve", guardianNameConfirm: "김보호" });
    const started = await checkoutStart();
    expect(started.status).toBe(200);
    const { checkoutId, customerKey } = started.body as { checkoutId: string; customerKey: string };
    const confirmed = await request(h.app).post("/api/billing/checkout/confirm").set(auth("tok-minor")).send({ checkoutId, authKey: "auth-key-IDENTITY-1", customerKey });
    expect(confirmed.body.outcome).toBe("succeeded");
    h.setGuardianIdentityRequired(true);
    const charges = h.toss.actualCharges;
    h.setNow(kst("2027-02-15T03:00"));
    expect((await request(h.app).post("/internal/billing/tick").set("Authorization", `Bearer ${TEST_CRON_SECRET}`)).status).toBe(200);
    expect(h.toss.actualCharges).toBe(charges + 1);
    expect(h.store.subscriptions().find((s) => s.userId === USERS["tok-minor"])?.status).toBe("active");
  });
});

describe("개인정보", () => {
  it("동의 행·응답·로그에 이름·전화번호·생년월일·CI를 남기지 않는다(id·시각·방법만)", async () => {
    const token = await requestConsent();
    const id = await verify(token);
    const done = await complete(id);
    const approved = await decide(token, APPROVE);
    const row = guardianRow();
    const identityKeys = Object.keys(row).filter((key) => key.startsWith("identity"));
    expect(identityKeys.sort()).toEqual([
      "identityVerificationId",
      "identityVerificationIssuedAt",
      "identityVerificationMethod",
      "identityVerificationStartCount",
      "identityVerificationStartDay",
      "identityVerifiedAt",
    ]);
    const text = JSON.stringify([row, done.body, approved.body, (await view(token)).body, h.consent.events]) + consoleOutput.join("\n");
    expect(text).not.toMatch(/birth|phone|\bci\b|\bdi\b|verifiedCustomer/i);
    expect(consoleOutput.join("\n")).not.toContain(id);
  });

  it("로그 경로에서 본인인증 id를 가린다", () => {
    expect(redactPathForLog(`/api/guardian-identity-verifications/gv_${"a".repeat(32)}/complete`)).toBe(
      "/api/guardian-identity-verifications/:token/complete",
    );
    expect(redactPathForLog(`/api/guardian-consents/${"x".repeat(43)}/identity-verification`)).toBe("/api/guardian-consents/:token/identity-verification");
  });
});
