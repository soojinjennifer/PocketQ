import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEV_OUTBOX_FILE,
  DevOutboxGuardianNotifier,
  DisabledGuardianNotifier,
  GuardianNotifierSendError,
  NcpOutboundMailerGuardianNotifier,
  resolveGuardianNotifier,
} from "./guardianNotifier";
import { errorSurface } from "../../test-support/errorSurface";
import type { NcpFetch, NcpMailClient } from "./ncp/ncpMailClient";
import { NcpMailError } from "./ncp/ncpMailClient";

const NCP_INPUT = {
  accessKey: "TEST_ACCESS_KEY_VALUE",
  secretKey: "TEST_SECRET_KEY_VALUE",
  senderAddress: "no-reply@groundmoyo.com",
  senderName: "",
  serviceId: "ncp:mail:kr:123456789012:main",
  apiBaseUrl: "",
  legacyApiUrl: "",
};

let dir: string;

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  dir = await mkdtemp(join(tmpdir(), "pq-outbox-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("guardianNotifier (Q-O5)", () => {
  it("dev-outbox: 링크 원문은 파일(0600)에만, 콘솔은 마스킹", async () => {
    const notifier = new DevOutboxGuardianNotifier(dir);
    const link = "https://pocketq.test/guardian-consent/TOKEN_RAW_VALUE_aaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    await notifier.sendConsentRequest({ to: "parent@example.com", scope: "subscription", studentNickname: "학생", link, expiresAt: new Date("2027-01-17T05:00:00Z") });
    await notifier.sendDecisionReceipt({ to: "parent@example.com", scope: "subscription", decision: "approved", revokeLink: "https://pocketq.test/guardian-consent/revoke/REVOKE_RAW" });
    const file = join(dir, DEV_OUTBOX_FILE);
    const lines = (await readFile(file, "utf8")).trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines[0]).toMatchObject({ type: "consent_request", to: "parent@example.com", link });
    expect(lines[1]).toMatchObject({ type: "decision_receipt", decision: "approved", revokeLink: "https://pocketq.test/guardian-consent/revoke/REVOKE_RAW" });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const logged = JSON.stringify(vi.mocked(console.info).mock.calls);
    expect(logged).not.toContain("TOKEN_RAW_VALUE");
    expect(logged).not.toContain("REVOKE_RAW");
    expect(logged).not.toContain("parent@example.com");
    expect(logged).toContain("pa****@example.com");
  });

  it("운영 기본은 Disabled(available false), 운영에서 dev-outbox 지정도 Disabled", async () => {
    expect(resolveGuardianNotifier({ nodeEnv: "production", guardianNotifier: "" }).available).toBe(false);
    expect(resolveGuardianNotifier({ nodeEnv: "production", guardianNotifier: "dev-outbox" }).available).toBe(false);
    expect(resolveGuardianNotifier({ nodeEnv: "development", guardianNotifier: "" }).available).toBe(false);
    expect(resolveGuardianNotifier({ nodeEnv: "development", guardianNotifier: "dev-outbox" }, { outboxDir: dir })).toBeInstanceOf(DevOutboxGuardianNotifier);
    await expect(new DisabledGuardianNotifier().sendConsentRequest()).rejects.toThrow();
  });

  it("ncp: 설정이 유효하면 NCP 발송기, 운영(production)에서도 쓸 수 있다", () => {
    for (const nodeEnv of ["production", "development"]) {
      const notifier = resolveGuardianNotifier({ nodeEnv, guardianNotifier: "ncp", ncp: NCP_INPUT });
      expect(notifier).toBeInstanceOf(NcpOutboundMailerGuardianNotifier);
      expect(notifier.available).toBe(true);
    }
  });

  it("ncp: 설정 오류면 Disabled + 이유 코드만 콜백·경고(키 값 없음)", () => {
    const reasons: string[] = [];
    const notifier = resolveGuardianNotifier(
      { nodeEnv: "production", guardianNotifier: "ncp", ncp: { ...NCP_INPUT, senderAddress: "" } },
      { onConfigInvalid: (reason) => reasons.push(reason) },
    );
    expect(notifier).toBeInstanceOf(DisabledGuardianNotifier);
    expect(reasons).toEqual(["sender_address_missing"]);
    expect(resolveGuardianNotifier({ nodeEnv: "production", guardianNotifier: "ncp" }).available).toBe(false);
    const warned = JSON.stringify(vi.mocked(console.warn).mock.calls);
    expect(warned).toContain("sender_address_missing");
    expect(warned).not.toContain("TEST_SECRET_KEY_VALUE");
    expect(warned).not.toContain("TEST_ACCESS_KEY_VALUE");
  });

  it.each([
    [{ serviceId: "" }, "service_id_missing"],
    [{ serviceId: "mail-11112222-3333" }, "service_id_invalid"],
    [{ legacyApiUrl: "https://mail.apigw.ntruss.com/api/v1/mails" }, "api_url_legacy"],
    [{ apiBaseUrl: "https://sens.apigw.ntruss.com/mail/v2" }, "api_url_invalid"],
  ] as const)("ncp(운영): %j → Disabled + 이유 %s만(값 없음), 발송 시도 없음", async (patch, reason) => {
    const reasons: string[] = [];
    let fetched = 0;
    const notifier = resolveGuardianNotifier(
      { nodeEnv: "production", guardianNotifier: "ncp", ncp: { ...NCP_INPUT, ...patch } },
      {
        onConfigInvalid: (r) => reasons.push(r),
        fetchImpl: () => {
          fetched += 1;
          return Promise.resolve(new Response("{}", { status: 202 }));
        },
      },
    );
    expect(notifier).toBeInstanceOf(DisabledGuardianNotifier);
    expect(notifier.available).toBe(false);
    expect(reasons).toEqual([reason]);
    await expect(notifier.sendConsentRequest({ to: "p@example.com", scope: "subscription", studentNickname: null, link: "x", expiresAt: new Date() })).rejects.toThrow();
    expect(fetched).toBe(0);
    const warned = JSON.stringify(vi.mocked(console.warn).mock.calls);
    expect(warned).toContain(reason);
    for (const value of ["123456789012", "11112222", "mail.apigw.ntruss.com", "/mail/v2", NCP_INPUT.secretKey, NCP_INPUT.accessKey]) {
      expect(warned).not.toContain(value);
    }
  });

  it("ncp 발송기: 동의 요청은 문안대로 보내고 콘솔은 마스킹, 실패는 GuardianNotifierSendError(kind·retryable)", async () => {
    const bodies: Record<string, unknown>[] = [];
    let status = 202;
    const fetchImpl: NcpFetch = (_url, init) => {
      bodies.push(JSON.parse(init.body as string) as Record<string, unknown>);
      return Promise.resolve(new Response(JSON.stringify(status < 300 ? { requestId: "REQ-1", requestCount: 1 } : { error: { errorCode: "Unauthorized" } }), { status }));
    };
    const notifier = resolveGuardianNotifier({ nodeEnv: "production", guardianNotifier: "ncp", ncp: NCP_INPUT }, { fetchImpl, nowMs: () => 1 });
    const link = "https://pocketq.test/guardian-consent/TOKEN_RAW_VALUE_ccccccccccccccccccccccccccccc";
    await notifier.sendConsentRequest({ to: "parent@example.com", scope: "subscription", studentNickname: "학생", link, expiresAt: new Date("2027-01-17T05:00:00Z") });
    expect(bodies[0]).toMatchObject({ title: "[수풀잉] 자녀의 구독 결제 동의 요청", recipients: [{ address: "parent@example.com", type: "TO" }], advertising: false });
    expect(String(bodies[0]?.["body"])).toContain(link);
    const logged = JSON.stringify(vi.mocked(console.info).mock.calls);
    expect(logged).toContain("pa****@example.com");
    expect(logged).not.toContain("parent@example.com");
    expect(logged).not.toContain("TOKEN_RAW_VALUE");

    status = 401;
    const error = await notifier.sendDecisionReceipt({ to: "parent@example.com", scope: "subscription", decision: "declined" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GuardianNotifierSendError);
    expect(error).toMatchObject({ kind: "auth", retryable: false, code: "Unauthorized" });
  });

  describe("ncp 발송기 실패 무누출(MEDIUM-1)", () => {
    const TO = "guardian.parent@example.com";
    const LINK = "https://pocketq.test/guardian-consent/TOKEN_RAW_VALUE_ddddddddddddddddddddddddddddd";
    const REVOKE = "https://pocketq.test/guardian-consent/revoke/REVOKE_RAW_VALUE_eeeeeeeeeeeeeeeeeeeeeeeeee";
    const POISON = `${NCP_INPUT.secretKey} ${NCP_INPUT.accessKey} ${TO} ${LINK} ${REVOKE}`;
    const SECRETS = [NCP_INPUT.secretKey, NCP_INPUT.accessKey, TO, "guardian.parent", "TOKEN_RAW_VALUE", "REVOKE_RAW_VALUE", "guardian-consent/"];

    const captureConsole = (): string[] => {
      const out: string[] = [];
      for (const method of ["log", "info", "warn", "error", "debug"] as const) {
        vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
          out.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
        });
      }
      return out;
    };

    const fetchCases: [string, NcpFetch, string][] = [
      ["network", () => Promise.reject(Object.assign(new TypeError(`fetch failed ${POISON}`), { cause: new Error(POISON) })), "network"],
      ["timeout", () => Promise.reject(Object.assign(new Error(POISON, { cause: POISON }), { name: "TimeoutError" })), "timeout"],
      ["invalid_response", () => Promise.resolve(new Response(JSON.stringify({ message: POISON }), { status: 200 })), "invalid_response"],
      [
        "rejected",
        () => Promise.resolve(new Response(JSON.stringify({ error: { errorCode: "InvalidParameter", message: POISON, detail: POISON, fieldErrors: { address: POISON } } }), { status: 400 })),
        "rejected",
      ],
      ["auth", () => Promise.resolve(new Response(JSON.stringify({ error: { errorCode: "Unauthorized", message: POISON } }), { status: 401 })), "auth"],
      ["throttled", () => Promise.resolve(new Response(JSON.stringify({ error: { errorCode: "ThrottlingExceeded", message: POISON } }), { status: 429 })), "server"],
      ["server", () => Promise.resolve(new Response(POISON, { status: 500 })), "server"],
    ];

    it.each(fetchCases)("실제 클라이언트 %s: GuardianNotifierSendError·콘솔에 키·수신 주소·링크 없음(동의 요청·승인 안내 모두)", async (_label, fetchImpl, kind) => {
      const out = captureConsole();
      const notifier = resolveGuardianNotifier({ nodeEnv: "production", guardianNotifier: "ncp", ncp: NCP_INPUT }, { fetchImpl, nowMs: () => 1 });
      const errors = [
        await notifier.sendConsentRequest({ to: TO, scope: "subscription", studentNickname: "학생", link: LINK, expiresAt: new Date("2027-01-17T05:00:00Z") }).catch((e: unknown) => e),
        await notifier.sendDecisionReceipt({ to: TO, scope: "subscription", decision: "approved", revokeLink: REVOKE }).catch((e: unknown) => e),
      ];
      for (const error of errors) {
        expect(error).toBeInstanceOf(GuardianNotifierSendError);
        expect((error as GuardianNotifierSendError).kind).toBe(kind);
        expect((error as GuardianNotifierSendError).cause).toBeUndefined();
        const surface = errorSurface(error);
        for (const secret of SECRETS) expect(surface).not.toContain(secret);
      }
      const logged = out.join("\n");
      for (const secret of SECRETS) expect(logged).not.toContain(secret);
    });

    it("클라이언트가 NcpMailError가 아닌 오류(비밀 포함)를 던져도 network로 감싸고 원문을 버린다", async () => {
      const out = captureConsole();
      const client: NcpMailClient = { send: () => Promise.reject(Object.assign(new Error(POISON, { cause: POISON }), { code: NCP_INPUT.secretKey })) };
      const error = await new NcpOutboundMailerGuardianNotifier(client).sendConsentRequest({ to: TO, scope: "subscription", studentNickname: null, link: LINK, expiresAt: new Date() }).catch((e: unknown) => e);
      expect(error).toMatchObject({ kind: "network", retryable: true, code: null });
      const surface = errorSurface(error);
      for (const secret of SECRETS) expect(surface).not.toContain(secret);
      expect(out.join("\n")).toBe("");
    });

    it("NcpMailError의 code는 그대로 옮기되(영문 오류 코드) 다른 필드는 옮기지 않는다", async () => {
      const client: NcpMailClient = { send: () => Promise.reject(new NcpMailError("auth", false, 401, "Unauthorized")) };
      const error = await new NcpOutboundMailerGuardianNotifier(client).sendDecisionReceipt({ to: TO, scope: "subscription", decision: "declined" }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(GuardianNotifierSendError);
      expect(Object.keys(error as object).sort()).toEqual(["code", "kind", "name", "retryable"]);
      expect(error).toMatchObject({ kind: "auth", retryable: false, code: "Unauthorized" });
    });
  });
});
