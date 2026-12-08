/**
 * 보호자 동의 메일(NCP SENS 메일 v2, Q19 — 옛 Outbound Mailer는 SENS로 통합) 통합 테스트: createApp + 실제 라우터 + 메모리 저장소 + 실제 NCP 발송기(fetch만 가짜).
 * 실제 NCP를 부르지 않는다. 정상·500·401·승인 메일 실패·재발송 실패(이전 링크 유지, 오너 D3)를 확인한다.
 */
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveGuardianNotifier } from "../../infrastructure/notify/guardianNotifier";
import { errorSurface } from "../../test-support/errorSurface";
import type { NcpFetch } from "../../infrastructure/notify/ncp/ncpMailClient";
import { kst } from "../../test-support/billingFixtures";
import { createHarness, type Harness } from "../../test-support/billingPhase2Harness";
import { resetBillingAlerts } from "./opsAlert";

const getUserMock = vi.fn();

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ auth: { getUser: getUserMock } })),
}));

const ACCESS_KEY = "TEST_NCP_ACCESS_KEY_0001";
const SECRET_KEY = "TEST_NCP_SECRET_KEY_000000000001";
const SERVICE_ID = "ncp:mail:kr:123456789012:main";
const GUARDIAN_EMAIL = "guardian.parent@example.com";
const REQUEST_BODY = { guardianName: "김 보호", relation: "mother", email: GUARDIAN_EMAIL };

interface SentMail {
  url: string;
  headers: Record<string, string>;
  payload: { title: string; body: string; recipients: { address: string; type: string }[]; advertising: boolean; senderAddress: string };
}

let MINOR = "";
let seq = 0;
let h: Harness;
let consoleOutput: string[];
let sent: SentMail[];
/** 다음 응답들(앞에서부터 하나씩 쓴다). 비면 202 성공. */
let queue: (() => Response | Promise<Response>)[];

const ok = () => new Response(JSON.stringify({ requestId: `REQ-${sent.length}`, requestCount: 1, createDateTime: "2026-11-30T12:00:00.000" }), { status: 202 });
const fail = (status: number, errorCode: string) => () =>
  new Response(JSON.stringify({ error: { errorCode, message: `x ${GUARDIAN_EMAIL}`, fieldErrors: { "recipients[0].address": GUARDIAN_EMAIL } } }), { status });

const fetchImpl: NcpFetch = (url, init) => {
  sent.push({ url, headers: init.headers as Record<string, string>, payload: JSON.parse(init.body as string) as SentMail["payload"] });
  return Promise.resolve().then(() => (queue.shift() ?? ok)());
};

function auth() {
  return { Authorization: "Bearer tok-minor" };
}

function alerts(): Record<string, unknown>[] {
  return consoleOutput
    .filter((line) => line.startsWith("[billing-alert] "))
    .map((line) => JSON.parse(line.slice("[billing-alert] ".length)) as Record<string, unknown>);
}

function tokenFrom(mail: SentMail | undefined, kind: "consent" | "revoke"): string {
  const pattern = kind === "consent" ? /guardian-consent\/([A-Za-z0-9_-]{43})"/ : /guardian-consent\/revoke\/([A-Za-z0-9_-]{43})"/;
  const match = pattern.exec(mail?.payload.body ?? "");
  if (!match?.[1]) throw new Error("메일 본문에 링크가 없습니다.");
  return match[1];
}

function postRequest(body: Record<string, unknown> = REQUEST_BODY) {
  return request(h.app).post("/api/billing/guardian-consents").set(auth()).send(body);
}

beforeEach(async () => {
  vi.restoreAllMocks();
  resetBillingAlerts();
  consoleOutput = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      consoleOutput.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "));
    });
  }
  sent = [];
  queue = [];
  seq += 1;
  MINOR = `a${String(seq).padStart(7, "0")}-0000-4000-8000-000000000001`;
  getUserMock.mockReset();
  getUserMock.mockImplementation((token: string) =>
    token === "tok-minor"
      ? Promise.resolve({ data: { user: { id: MINOR, created_at: kst("2026-11-20T10:00").toISOString(), user_metadata: {} } }, error: null })
      : Promise.resolve({ data: { user: null }, error: { message: "invalid" } }),
  );
  h = createHarness({
    guardianNotifier: resolveGuardianNotifier(
      {
        nodeEnv: "production",
        guardianNotifier: "ncp",
        ncp: { accessKey: ACCESS_KEY, secretKey: SECRET_KEY, senderAddress: "no-reply@groundmoyo.com", senderName: "", serviceId: SERVICE_ID, apiBaseUrl: "", legacyApiUrl: "" },
      },
      { fetchImpl },
    ),
  });
  h.store.addUser(MINOR, { trialEndsAt: kst("2026-11-27T10:00"), email: "minor.student@example.com", nickname: "<중학생>" });
  const declared = await request(h.app).post("/api/billing/age-declaration").set(auth()).send({ declaration: "minor_under_19" });
  expect(declared.status).toBeLessThan(300);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function expectNoSecretsInConsole(...extra: string[]): void {
  const all = consoleOutput.join("\n");
  for (const secret of [SECRET_KEY, ACCESS_KEY, GUARDIAN_EMAIL, ...extra]) expect(all).not.toContain(secret);
}

describe("보호자 동의 메일 — NCP 발송기 + 실제 라우터", () => {
  it("정상: 201, NCP 문서 형식으로 1회 발송, 메일 링크로 GET 200, 승인 → 철회 링크 메일, 콘솔에 비밀 없음", async () => {
    const res = await postRequest();
    expect(res.status).toBe(201);
    expect(sent).toHaveLength(1);
    const mail = sent[0];
    expect(mail?.url).toBe(`https://sens.apigw.ntruss.com/mail/v2/services/${SERVICE_ID}/requests`);
    expect(Object.keys(mail?.headers ?? {}).sort()).toEqual(
      ["Content-Type", "x-ncp-apigw-signature-v2", "x-ncp-apigw-timestamp", "x-ncp-iam-access-key"].sort(),
    );
    expect(mail?.headers["x-ncp-apigw-timestamp"]).toMatch(/^\d{13}$/);
    expect(mail?.payload).toMatchObject({
      title: "[수풀잉] 자녀의 구독 결제 동의 요청",
      senderAddress: "no-reply@groundmoyo.com",
      recipients: [{ address: GUARDIAN_EMAIL, type: "TO" }],
      advertising: false,
    });
    expect(mail?.payload.recipients[0]).not.toHaveProperty("name");
    expect(mail?.payload.body).toContain("&lt;중학생&gt;");
    const token = tokenFrom(mail, "consent");
    expect(JSON.stringify(res.body)).not.toContain(token);
    expect(h.store.guardians()[0]?.sendCount).toBe(1);
    expect((await request(h.app).get(`/api/guardian-consents/${token}`)).status).toBe(200);

    const decided = await request(h.app).post(`/api/guardian-consents/${token}/decision`).send({ decision: "approve", guardianNameConfirm: "김보호" });
    expect(decided.status).toBe(200);
    expect(decided.body).toEqual({ state: "approved", revokeAvailable: true, decidedAt: expect.any(String), revokeToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
    expect(sent[1]?.payload.title).toBe("[수풀잉] 보호자 동의 완료 안내");
    const revokeToken = tokenFrom(sent[1], "revoke");
    expect(alerts()).toEqual([]);
    expectNoSecretsInConsole(token, revokeToken);
  });

  it("NCP 500 → 503 guardian_notifier_unavailable, 발송 기록 없음, warn guardian_mail_failed(사용자 id 없음)", async () => {
    queue = [fail(500, "InternalServerError")];
    const res = await postRequest();
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("guardian_notifier_unavailable");
    expect(h.store.guardians()[0]?.lastSentAt).toBeNull();
    expect(alerts()).toEqual([{ kind: "guardian_mail_failed", level: "warn", code: "server", step: "consent_request" }]);
    expectNoSecretsInConsole(tokenFrom(sent[0], "consent"));

    // 처음 요청이 실패한 뒤 다시 보내면 같은 행을 새 토큰으로 갱신해 성공한다(쿨다운 없음 — 보낸 적이 없다).
    const retry = await postRequest();
    expect(retry.status).toBe(201);
    expect(h.store.guardians()).toHaveLength(1);
    expect((await request(h.app).get(`/api/guardian-consents/${tokenFrom(sent[0], "consent")}`)).status).toBe(404);
    expect((await request(h.app).get(`/api/guardian-consents/${tokenFrom(sent[1], "consent")}`)).status).toBe(200);
  });

  it("NCP 401(인증) → 503, critical guardian_mail_rejected", async () => {
    queue = [fail(401, "Unauthorized")];
    const res = await postRequest();
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("guardian_notifier_unavailable");
    expect(alerts()).toEqual([{ kind: "guardian_mail_rejected", level: "critical", code: "auth:Unauthorized", step: "consent_request" }]);
    expectNoSecretsInConsole();
  });

  it.each([
    [403, "Forbidden", "guardian_mail_rejected", "critical", "auth:Forbidden"],
    [404, "NotFound", "guardian_mail_rejected", "critical", "rejected:NotFound"],
    [429, "ResourceQuotaExceeded", "guardian_mail_rejected", "critical", "rejected:ResourceQuotaExceeded"],
    [429, "ThrottlingExceeded", "guardian_mail_failed", "warn", "server"],
    [413, "ContentTooLarge", "guardian_mail_rejected", "critical", "rejected:ContentTooLarge"],
  ] as const)("NCP %i %s → 503, %s(%s, code %s), 알림·콘솔에 수신 주소 없음", async (status, errorCode, kind, level, code) => {
    queue = [fail(status, errorCode)];
    const res = await postRequest();
    expect(res.status).toBe(503);
    expect(sent).toHaveLength(1);
    expect(alerts()).toEqual([{ kind, level, code, step: "consent_request" }]);
    expectNoSecretsInConsole(SERVICE_ID);
  });

  it("승인 메일 실패 → 200 revokeAvailable false, critical guardian_receipt_failed(사용자 앞 4자)", async () => {
    expect((await postRequest()).status).toBe(201);
    const token = tokenFrom(sent[0], "consent");
    queue = [fail(500, "InternalServerError")];
    const decided = await request(h.app).post(`/api/guardian-consents/${token}/decision`).send({ decision: "approve", guardianNameConfirm: "김 보호" });
    expect(decided.status).toBe(200);
    expect(decided.body).toEqual({ state: "approved", revokeAvailable: false, decidedAt: expect.any(String), revokeToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
    expect(h.store.guardians()[0]?.status).toBe("approved");
    expect(alerts()).toEqual([{ kind: "guardian_receipt_failed", level: "critical", user: `${MINOR.slice(0, 4)}****`, code: "server", step: "approved_receipt" }]);
    expectNoSecretsInConsole(token, MINOR, tokenFrom(sent[1], "revoke"));
  });

  it("거절 메일 실패 → 200 declined, warn guardian_mail_failed(declined_receipt)", async () => {
    expect((await postRequest()).status).toBe(201);
    queue = [() => new Response("", { status: 200 })];
    const decided = await request(h.app).post(`/api/guardian-consents/${tokenFrom(sent[0], "consent")}/decision`).send({ decision: "decline", guardianNameConfirm: "김 보호" });
    expect(decided.status).toBe(200);
    expect(decided.body).toEqual({ state: "declined", revokeAvailable: false, decidedAt: expect.any(String) });
    expect(alerts()).toEqual([{ kind: "guardian_mail_failed", level: "warn", code: "invalid_response", step: "declined_receipt" }]);
  });

  it("D3 재발송·정보 수정 실패 → 503, 이전 링크 GET 200 유지·저장된 정보 그대로 / 다음 성공 시에만 교체", async () => {
    expect((await postRequest()).status).toBe(201);
    const firstToken = tokenFrom(sent[0], "consent");
    const before = { ...h.store.guardians()[0] };

    h.setNow(new Date(h.now().getTime() + 61_000));
    queue = [fail(500, "InternalServerError")];
    const failed = await postRequest({ guardianName: "이 보호", relation: "father", email: "other.parent@example.com" });
    expect(failed.status).toBe(503);
    expect(sent).toHaveLength(2);
    const failedToken = tokenFrom(sent[1], "consent");

    const after = h.store.guardians()[0];
    expect(after?.tokenHash).toBe(before.tokenHash);
    expect(after?.guardianName).toBe("김 보호");
    expect(after?.guardianRelation).toBe("mother");
    expect(after?.guardianContactEncrypted).toBe(before.guardianContactEncrypted);
    expect(after?.sendCount).toBe(1);
    expect(after?.lastSentAt?.getTime()).toBe(before.lastSentAt?.getTime());
    expect((await request(h.app).get(`/api/guardian-consents/${firstToken}`)).status).toBe(200);
    expect((await request(h.app).get(`/api/guardian-consents/${failedToken}`)).status).toBe(404);
    const current = await request(h.app).get("/api/billing/guardian-consents/current").set(auth());
    expect(current.body).toMatchObject({ status: "pending", guardianNameMasked: "김**호" });

    // 실패한 시도는 발송으로 치지 않는다(쿨다운·하루 횟수 불변) — 바로 다시 보내 성공하면 그때 교체된다.
    h.setNow(new Date(h.now().getTime() + 1_000));
    const resent = await postRequest({ guardianName: "이 보호", relation: "father", email: "other.parent@example.com" });
    expect(resent.status).toBe(201);
    expect(resent.body.guardianNameMasked).toBe("이**호");
    expect(h.store.guardians()[0]?.sendCount).toBe(2);
    expect((await request(h.app).get(`/api/guardian-consents/${firstToken}`)).status).toBe(404);
    expect((await request(h.app).get(`/api/guardian-consents/${tokenFrom(sent[2], "consent")}`)).status).toBe(200);
    expectNoSecretsInConsole(firstToken, failedToken, "other.parent@example.com");
  });

  describe("서비스 경로 실패 무누출(MEDIUM-1): 업체 오류 원문에 키·주소·링크가 섞여도 응답·콘솔·알림에 남지 않는다", () => {
    const POISON = `${SECRET_KEY} ${ACCESS_KEY} ${GUARDIAN_EMAIL} https://pocketq.test/guardian-consent/POISON_LINK_TOKEN`;
    const cases: [string, () => Response | Promise<Response>, string, string][] = [
      ["network", () => Promise.reject(Object.assign(new TypeError(`fetch failed ${POISON}`), { cause: new Error(POISON) })), "guardian_mail_failed", "network"],
      ["timeout", () => Promise.reject(Object.assign(new Error(POISON, { cause: POISON }), { name: "TimeoutError" })), "guardian_mail_failed", "timeout"],
      ["invalid_response", () => new Response(JSON.stringify({ message: POISON }), { status: 200 }), "guardian_mail_failed", "invalid_response"],
      [
        "rejected",
        () => new Response(JSON.stringify({ error: { errorCode: "InvalidParameter", message: POISON, detail: POISON, fieldErrors: { address: POISON } } }), { status: 400 }),
        "guardian_mail_rejected",
        "rejected:InvalidParameter",
      ],
      ["auth", () => new Response(JSON.stringify({ error: { errorCode: "Unauthorized", message: POISON } }), { status: 401 }), "guardian_mail_rejected", "auth:Unauthorized"],
      ["auth(코드 자리에 비밀 키)", () => new Response(JSON.stringify({ error: { errorCode: SECRET_KEY, message: POISON } }), { status: 403 }), "guardian_mail_rejected", "auth"],
    ];

    it.each(cases)("동의 요청 %s → 503, 응답·콘솔·알림에 비밀 없음", async (_label, respond, alertKind, code) => {
      queue = [respond];
      const res = await postRequest();
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe("guardian_notifier_unavailable");
      expect(alerts()).toEqual([expect.objectContaining({ kind: alertKind, code, step: "consent_request" })]);
      const sentToken = tokenFrom(sent[0], "consent");
      const responseText = JSON.stringify(res.body) + JSON.stringify(res.headers);
      for (const secret of [SECRET_KEY, ACCESS_KEY, GUARDIAN_EMAIL, "POISON_LINK_TOKEN", sentToken]) expect(responseText).not.toContain(secret);
      expectNoSecretsInConsole("POISON_LINK_TOKEN", sentToken, "guardian-consent/");
    });

    it.each(cases)("승인 안내 %s → 200 revokeAvailable false, 콘솔·알림에 비밀(철회 링크 포함) 없음", async (_label, respond) => {
      expect((await postRequest()).status).toBe(201);
      const token = tokenFrom(sent[0], "consent");
      queue = [respond];
      const decided = await request(h.app).post(`/api/guardian-consents/${token}/decision`).send({ decision: "approve", guardianNameConfirm: "김 보호" });
      expect(decided.body).toEqual({ state: "approved", revokeAvailable: false, decidedAt: expect.any(String), revokeToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
      expect(alerts().map((a) => a["kind"])).toEqual(["guardian_receipt_failed"]);
      expectNoSecretsInConsole("POISON_LINK_TOKEN", token, tokenFrom(sent[1], "revoke"), "guardian-consent/", MINOR);
    });

    it("errorSurface 헬퍼 자체 확인: 비밀이 든 오류는 잡아낸다(무누출 단언이 공허하지 않음)", () => {
      expect(errorSurface(Object.assign(new Error("x"), { code: SECRET_KEY }))).toContain(SECRET_KEY);
      expect(errorSurface(new Error("x", { cause: GUARDIAN_EMAIL }))).toContain(GUARDIAN_EMAIL);
    });
  });

  describe("D3 경합(MEDIUM-2): 재발송 메일이 나가는 중 이전 링크로 보호자가 결정", () => {
    it.each([
      ["approve", "approved"],
      ["decline", "declined"],
    ] as const)("%s → 재발송 409, 행 불변(%s·이름·연락처·토큰), 새 링크 404, 이전 결정 유지", async (decision, state) => {
      expect((await postRequest()).status).toBe(201);
      const firstToken = tokenFrom(sent[0], "consent");

      h.setNow(new Date(h.now().getTime() + 61_000));
      let decidedStatus = 0;
      let decidedBody: unknown = null;
      // 재발송 fetch가 응답하기 전에(발송 중) 보호자가 이전 링크로 결정한다. 그 결정의 안내 메일은 같은 fetch로 성공한다.
      queue = [
        async () => {
          const decided = await request(h.app).post(`/api/guardian-consents/${firstToken}/decision`).send({ decision, guardianNameConfirm: "김 보호" });
          decidedStatus = decided.status;
          decidedBody = decided.body;
          return ok();
        },
      ];
      const resent = await postRequest({ guardianName: "이 보호", relation: "father", email: "other.parent@example.com" });
      expect(decidedStatus).toBe(200);
      expect(decidedBody).toMatchObject({ state });
      const afterDecision = { ...h.store.guardians()[0] };

      expect(resent.status).toBe(409);
      expect(resent.body.error.code).toBe("conflict");
      // 메일 순서: [0] 처음 요청, [1] 재발송(발송 중 결정), [2] 결정 안내
      expect(sent).toHaveLength(3);
      const resentToken = tokenFrom(sent[1], "consent");
      expect(sent[2]?.payload.recipients[0]?.address).toBe(GUARDIAN_EMAIL);

      const row = h.store.guardians()[0];
      expect(h.store.guardians()).toHaveLength(1);
      expect(row).toEqual(afterDecision);
      expect(row?.status).toBe(state);
      expect(row?.guardianName).toBe("김 보호");
      expect(row?.guardianRelation).toBe("mother");
      expect(row?.sendCount).toBe(1);

      expect((await request(h.app).get(`/api/guardian-consents/${resentToken}`)).status).toBe(404);
      const old = await request(h.app).get(`/api/guardian-consents/${firstToken}`);
      expect(old.status).toBe(200);
      expect(old.body.state).toBe(state);
      const again = await request(h.app).post(`/api/guardian-consents/${firstToken}/decision`).send({ decision: decision === "approve" ? "decline" : "approve", guardianNameConfirm: "김 보호" });
      expect(again.status).toBe(409);
      const current = await request(h.app).get("/api/billing/guardian-consents/current").set(auth());
      expect(current.body).toMatchObject({ status: state, guardianNameMasked: "김**호" });
      expectNoSecretsInConsole(firstToken, resentToken, "other.parent@example.com");
    });
  });
});
