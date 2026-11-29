import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { errorSurface } from "../../../test-support/errorSurface";
import { createNcpMailClient, NcpMailError, type NcpFetch } from "./ncpMailClient";
import { evaluateNcpMailerConfig, type NcpMailerConfig } from "./ncpMailerConfig";

const ACCESS = "TESTACCESSKEY0000001";
const SECRET = "TESTSECRETKEY000000000000000000001";
const TO = "guardian.parent@example.com";
const BODY_SECRET_LINK = "https://pocketq.test/guardian-consent/TOKEN_RAW_VALUE_bbbbbbbbbbbbbbbbbbbbbbbbbbbb";

function config(): NcpMailerConfig {
  const result = evaluateNcpMailerConfig({ accessKey: ACCESS, secretKey: SECRET, senderAddress: "no-reply@groundmoyo.com", senderName: "", apiUrl: "" });
  if (!result.ok) throw new Error("config");
  return result.config;
}

interface Call {
  url: string;
  init: RequestInit;
}

function fakeFetch(respond: () => Promise<Response> | Response): { fetchImpl: NcpFetch; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    fetchImpl: (url, init) => {
      calls.push({ url, init });
      return Promise.resolve(respond());
    },
  };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

let logged: string[];
beforeEach(() => {
  logged = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
    });
  }
});
afterEach(() => vi.restoreAllMocks());

async function sendCatching(fetchImpl: NcpFetch, timeoutMs?: number): Promise<NcpMailError> {
  const client = createNcpMailClient({ config: config(), fetchImpl, nowMs: () => 1700000000000, ...(timeoutMs ? { timeoutMs } : {}) });
  const error = await client.send({ to: TO, title: "제목", body: `<a href="${BODY_SECRET_LINK}">x</a>` }).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(NcpMailError);
  return error as NcpMailError;
}

describe("NCP 메일 클라이언트", () => {
  it("POST 발송 URL, 문서 헤더(ms 타임스탬프·키·서명 v2), 정보성 본문, 수신자 이름 없음", async () => {
    const { fetchImpl, calls } = fakeFetch(() => json(201, { requestId: "20261129000000000001", count: 1 }));
    const client = createNcpMailClient({ config: config(), fetchImpl, nowMs: () => 1700000000000 });
    await expect(client.send({ to: TO, title: "[수풀잉] 제목", body: "<p>본문</p>" })).resolves.toEqual({ requestId: "20261129000000000001", count: 1 });

    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe("https://mail.apigw.ntruss.com/api/v1/mails");
    expect(call?.init.method).toBe("POST");
    expect(call?.init.headers).toEqual({
      "Content-Type": "application/json",
      "x-ncp-apigw-timestamp": "1700000000000",
      "x-ncp-iam-access-key": ACCESS,
      // ncpSignature.test.ts known-answer 1과 같은 입력(OpenSSL로 따로 계산)
      "x-ncp-apigw-signature-v2": "EnfXidtj9q9mYEfl6iin2aNOmzZIGChbgKZEAznpS+I=",
    });
    expect(call?.init.signal).toBeInstanceOf(AbortSignal);
    expect(call?.init.redirect).toBe("error");
    expect(JSON.parse(call?.init.body as string)).toEqual({
      senderAddress: "no-reply@groundmoyo.com",
      senderName: "수풀잉",
      title: "[수풀잉] 제목",
      body: "<p>본문</p>",
      recipients: [{ address: TO, type: "R" }],
      individual: true,
      advertising: false,
    });
  });

  it.each([
    [500, { error: { errorCode: "77303", message: "internal" } }, "server", true, "77303"],
    [500, { error: { errorCode: "77302" } }, "server", true, "77302"],
    [503, "not json", "server", true, null],
    [500, { error: { errorCode: "77301" } }, "rejected", false, "77301"],
    [400, { error: { errorCode: "77101", message: "auth" } }, "auth", false, "77101"],
    [401, {}, "auth", false, null],
    [403, { error: { errorCode: "77202" } }, "auth", false, "77202"],
    [403, { error: { errorCode: "77201" } }, "auth", false, "77201"],
    [400, { error: { errorCode: "77102", message: `bad ${TO}` } }, "rejected", false, "77102"],
    [404, { errorCode: 77103 }, "rejected", false, "77103"],
    [415, { code: "not-a-number-code" }, "rejected", false, null],
  ] as const)("%i %j → %s (retryable %s, code %s)", async (status, body, kind, retryable, code) => {
    const { fetchImpl } = fakeFetch(() => (typeof body === "string" ? new Response(body, { status }) : json(status, body)));
    const error = await sendCatching(fetchImpl);
    expect({ kind: error.kind, retryable: error.retryable, status: error.status, code: error.code }).toEqual({ kind, retryable, status, code });
  });

  it("타임아웃 → timeout(retryable), 네트워크 오류 → network(retryable)", async () => {
    const hang: NcpFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason instanceof Error ? init.signal.reason : new Error("aborted")));
      });
    const timeout = await sendCatching(hang, 20);
    expect([timeout.kind, timeout.retryable]).toEqual(["timeout", true]);

    const network = await sendCatching(() => Promise.reject(new TypeError("fetch failed")));
    expect([network.kind, network.retryable]).toEqual(["network", true]);
  });

  it("2xx인데 requestId 없음·JSON 아님 → invalid_response(재시도 안 함 — 발송 여부 모름)", async () => {
    for (const response of [json(200, { count: 1 }), new Response("<html>", { status: 200 }), new Response("", { status: 202 })]) {
      const error = await sendCatching(() => Promise.resolve(response));
      expect([error.kind, error.retryable]).toEqual(["invalid_response", false]);
    }
  });

  it("오류 메시지·로그에 키·서명·수신 주소·링크·응답 본문이 없고, 자동 재시도하지 않는다", async () => {
    const { fetchImpl, calls } = fakeFetch(() => json(500, { error: { errorCode: "77303", message: `fail for ${TO} ${SECRET}` } }));
    const error = await sendCatching(fetchImpl);
    expect(calls).toHaveLength(1);
    const surface = `${error.message} ${JSON.stringify(error)} ${logged.join("\n")}`;
    for (const secret of [SECRET, ACCESS, TO, "TOKEN_RAW_VALUE", "EnfXidtj9q9mYEfl6iin2aNOmzZIGChbgKZEAznpS+I=", "fail for"]) {
      expect(surface).not.toContain(secret);
    }
  });

  describe("실패 경로 무누출(MEDIUM-1): 업체 응답·오류 원문에 비밀이 섞여도 오류 객체·콘솔에 남지 않는다", () => {
    const POISON = `${SECRET} ${ACCESS} ${TO} ${BODY_SECRET_LINK}`;
    const SECRETS = [SECRET, ACCESS, TO, "guardian.parent", "TOKEN_RAW_VALUE", "guardian-consent/", "EnfXidtj9q9mYEfl6iin2aNOmzZIGChbgKZEAznpS+I="];
    const poisonedError = (name: string) => Object.assign(new Error(`upstream ${POISON}`, { cause: POISON }), { name });

    const cases: [string, NcpFetch, NcpMailError["kind"]][] = [
      ["network(TypeError·cause에 비밀)", () => Promise.reject(Object.assign(new TypeError(`fetch failed ${POISON}`), { cause: new Error(POISON) })), "network"],
      ["network(redirect 거부)", () => Promise.reject(new TypeError("fetch failed", { cause: new Error(`redirect mode is set to error: ${POISON}`) })), "network"],
      ["timeout(TimeoutError 메시지에 비밀)", () => Promise.reject(poisonedError("TimeoutError")), "timeout"],
      ["timeout(AbortError)", () => Promise.reject(poisonedError("AbortError")), "timeout"],
      ["network(본문 읽기 실패)", () => Promise.resolve({ ok: true, status: 200, text: () => Promise.reject(new Error(POISON)) } as unknown as Response), "network"],
      ["invalid_response(2xx 본문에 비밀)", () => Promise.resolve(json(200, { message: POISON, requestId: 7 })), "invalid_response"],
      ["invalid_response(2xx JSON 아님)", () => Promise.resolve(new Response(`<html>${POISON}`, { status: 200 })), "invalid_response"],
      ["rejected(400 본문에 비밀)", () => Promise.resolve(json(400, { error: { errorCode: "77102", message: POISON, details: POISON } })), "rejected"],
      ["rejected(코드가 비밀 문자열)", () => Promise.resolve(json(400, { errorCode: SECRET, code: TO })), "rejected"],
      ["auth(401 본문에 비밀)", () => Promise.resolve(json(401, { error: { errorCode: "77101", message: POISON } })), "auth"],
      ["server(500 JSON 아님)", () => Promise.resolve(new Response(POISON, { status: 500 })), "server"],
    ];

    it.each(cases)("%s", async (_label, fetchImpl, kind) => {
      const error = await sendCatching(fetchImpl);
      expect(error.kind).toBe(kind);
      expect(error.cause).toBeUndefined();
      const surface = errorSurface(error);
      for (const secret of SECRETS) {
        expect(surface).not.toContain(secret);
        expect(logged.join("\n")).not.toContain(secret);
      }
    });

    it("code는 숫자 오류 코드만 남는다", async () => {
      const error = await sendCatching(() => Promise.resolve(json(400, { errorCode: SECRET })));
      expect(error.code).toBeNull();
    });
  });

  it("리다이렉트를 따라가지 않는다 — 실제 fetch로 307 응답 시 network, 이동 대상에는 요청이 가지 않는다", async () => {
    const hits: { url: string; headers: IncomingMessage["headers"] }[] = [];
    const server = createServer((req, res) => {
      hits.push({ url: req.url ?? "", headers: req.headers });
      if (req.url === "/api/v1/mails") {
        res.writeHead(307, { Location: "/leak" });
        res.end();
        return;
      }
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ requestId: "LEAKED", count: 1 }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const local: NcpMailerConfig = { ...config(), apiUrl: `http://127.0.0.1:${port}/api/v1/mails` };
      const client = createNcpMailClient({ config: local, nowMs: () => 1700000000000 });
      const error = await client.send({ to: TO, title: "제목", body: BODY_SECRET_LINK }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(NcpMailError);
      expect((error as NcpMailError).kind).toBe("network");
      expect(hits.map((hit) => hit.url)).toEqual(["/api/v1/mails"]);
      const surface = errorSurface(error);
      for (const secret of [SECRET, ACCESS, TO, "TOKEN_RAW_VALUE", "/leak"]) {
        expect(surface).not.toContain(secret);
        expect(logged.join("\n")).not.toContain(secret);
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
