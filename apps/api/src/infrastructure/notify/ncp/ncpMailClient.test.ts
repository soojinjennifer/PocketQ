import { createHmac } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { errorSurface } from "../../../test-support/errorSurface";
import { createNcpMailClient, NcpMailError, type NcpFetch } from "./ncpMailClient";
import { evaluateNcpMailerConfig, type NcpMailerConfig } from "./ncpMailerConfig";

const ACCESS = "TESTACCESSKEY0000001";
const SECRET = "TESTSECRETKEY000000000000000000001";
const TO = "guardian.parent@example.com";
const SERVICE_ID = "ncp:mail:kr:123456789012:main";
const PATH = `/mail/v2/services/${SERVICE_ID}/requests`;
/** OpenSSL로 따로 계산(ncpSignature.test.ts known-answer 3과 같은 입력). */
const SIGNATURE = "zQ53fjOQuLrdNFi3i3rK62Fr4wAwzf3TpG9fZ/cGJo4=";
const BODY_SECRET_LINK = "https://pocketq.test/guardian-consent/TOKEN_RAW_VALUE_bbbbbbbbbbbbbbbbbbbbbbbbbbbb";

function config(): NcpMailerConfig {
  const result = evaluateNcpMailerConfig({ accessKey: ACCESS, secretKey: SECRET, senderAddress: "no-reply@groundmoyo.com", senderName: "", serviceId: SERVICE_ID, apiBaseUrl: "", legacyApiUrl: "" });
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
  it("POST SENS 메일 v2 URL(serviceId 인코딩 없음), 문서 헤더(ms 타임스탬프·키·서명 v2 — 서명 경로 = 요청 경로), 정보성 본문, 수신자 TO·이름 없음", async () => {
    const { fetchImpl, calls } = fakeFetch(() => json(202, { requestId: "20261130000000000001", requestCount: 1, createDateTime: "2026-11-30T12:00:00.000" }));
    const client = createNcpMailClient({ config: config(), fetchImpl, nowMs: () => 1700000000000 });
    await expect(client.send({ to: TO, title: "[수풀잉] 제목", body: "<p>본문</p>" })).resolves.toEqual({ requestId: "20261130000000000001", count: 1 });

    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe(`https://sens.apigw.ntruss.com${PATH}`);
    expect(call?.url).toBe("https://sens.apigw.ntruss.com/mail/v2/services/ncp:mail:kr:123456789012:main/requests");
    expect(call?.init.method).toBe("POST");
    expect(call?.init.headers).toEqual({
      "Content-Type": "application/json",
      "x-ncp-apigw-timestamp": "1700000000000",
      "x-ncp-iam-access-key": ACCESS,
      "x-ncp-apigw-signature-v2": SIGNATURE,
    });
    // 서명을 요청 URL의 경로로 직접 다시 계산해 비교한다(구현의 signaturePath를 쓰지 않음).
    const urlPath = (call?.url ?? "").slice("https://sens.apigw.ntruss.com".length);
    const recomputed = createHmac("sha256", SECRET).update(`POST ${urlPath}\n1700000000000\n${ACCESS}`, "utf8").digest("base64");
    expect((call?.init.headers as Record<string, string>)["x-ncp-apigw-signature-v2"]).toBe(recomputed);
    expect(call?.init.signal).toBeInstanceOf(AbortSignal);
    expect(call?.init.redirect).toBe("error");
    const payload = JSON.parse(call?.init.body as string) as Record<string, unknown>;
    expect(payload).toEqual({
      senderAddress: "no-reply@groundmoyo.com",
      senderName: "수풀잉",
      title: "[수풀잉] 제목",
      body: "<p>본문</p>",
      recipients: [{ address: TO, type: "TO" }],
      individual: true,
      advertising: false,
    });
    expect(call?.init.body as string).not.toContain('"R"');
  });

  it.each([
    [{ requestId: "REQ-A", requestCount: 3 }, 3],
    [{ requestId: "REQ-A" }, 0],
    [{ requestId: "REQ-A", requestCount: "1" }, 0],
    [{ requestId: "REQ-A", requestCount: 1.5 }, 0],
    [{ requestId: "REQ-A", count: 7 }, 0],
  ])("202 %j → count %i(requestCount 정수만)", async (body, count) => {
    const { fetchImpl } = fakeFetch(() => json(202, body));
    const client = createNcpMailClient({ config: config(), fetchImpl, nowMs: () => 1 });
    await expect(client.send({ to: TO, title: "t", body: "b" })).resolves.toEqual({ requestId: "REQ-A", count });
  });

  it("202 외 2xx도 requestId가 있으면 성공", async () => {
    const { fetchImpl } = fakeFetch(() => json(200, { requestId: "REQ-B", requestCount: 1 }));
    const client = createNcpMailClient({ config: config(), fetchImpl, nowMs: () => 1 });
    await expect(client.send({ to: TO, title: "t", body: "b" })).resolves.toEqual({ requestId: "REQ-B", count: 1 });
  });

  // 문서 오류 표 8개 코드(D7) + 코드 없는 상태별 기본 분류
  it.each([
    [400, { error: { errorCode: "InvalidParameter", message: `bad ${TO}`, fieldErrors: { "recipients[0].address": TO } } }, "rejected", false, "InvalidParameter"],
    [401, { error: { errorCode: "Unauthorized", message: "auth" } }, "auth", false, "Unauthorized"],
    [403, { error: { errorCode: "Forbidden", message: "no permission for serviceId" } }, "auth", false, "Forbidden"],
    [404, { error: { errorCode: "NotFound" } }, "rejected", false, "NotFound"],
    [413, { error: { errorCode: "ContentTooLarge" } }, "rejected", false, "ContentTooLarge"],
    [429, { error: { errorCode: "ResourceQuotaExceeded", detail: "monthly" } }, "rejected", false, "ResourceQuotaExceeded"],
    [429, { error: { errorCode: "ThrottlingExceeded" } }, "server", true, "ThrottlingExceeded"],
    [500, { error: { errorCode: "InternalServerError", message: "internal" } }, "server", true, "InternalServerError"],
    [401, {}, "auth", false, null],
    [403, "not json", "auth", false, null],
    [404, {}, "rejected", false, null],
    [429, {}, "server", true, null],
    [503, "not json", "server", true, null],
    [502, { error: { errorCode: "BadGateway" } }, "server", true, "BadGateway"],
    [400, { error: { errorCode: "Unauthorized" } }, "auth", false, "Unauthorized"],
    [409, { error: { errorCode: "SomethingNew" } }, "rejected", false, "SomethingNew"],
    [400, { error: { errorCode: 77102 } }, "rejected", false, "77102"],
    [415, { error: { errorCode: "not-a-code" } }, "rejected", false, null],
    [400, { errorCode: "InvalidParameter", code: "InvalidParameter" }, "rejected", false, null],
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
    for (const response of [json(202, { requestCount: 1 }), json(202, { requestId: "", requestCount: 1 }), new Response("<html>", { status: 200 }), new Response("", { status: 202 })]) {
      const error = await sendCatching(() => Promise.resolve(response));
      expect([error.kind, error.retryable]).toEqual(["invalid_response", false]);
    }
  });

  it("오류 메시지·로그에 키·서명·수신 주소·링크·응답 본문이 없고, 자동 재시도하지 않는다", async () => {
    const { fetchImpl, calls } = fakeFetch(() =>
      json(500, { error: { errorCode: "InternalServerError", message: `fail for ${TO} ${SECRET}`, detail: `detail ${TO}`, fieldErrors: { address: `field ${TO}` } } }),
    );
    const error = await sendCatching(fetchImpl);
    expect(calls).toHaveLength(1);
    const surface = `${error.message} ${JSON.stringify(error)} ${logged.join("\n")}`;
    for (const secret of [SECRET, ACCESS, TO, "TOKEN_RAW_VALUE", SIGNATURE, "fail for", "detail ", "field "]) {
      expect(surface).not.toContain(secret);
    }
  });

  describe("실패 경로 무누출(MEDIUM-1): 업체 응답·오류 원문에 비밀이 섞여도 오류 객체·콘솔에 남지 않는다", () => {
    const POISON = `${SECRET} ${ACCESS} ${TO} ${BODY_SECRET_LINK}`;
    const SECRETS = [SECRET, ACCESS, TO, "guardian.parent", "TOKEN_RAW_VALUE", "guardian-consent/", SIGNATURE];
    const poisonedError = (name: string) => Object.assign(new Error(`upstream ${POISON}`, { cause: POISON }), { name });

    const cases: [string, NcpFetch, NcpMailError["kind"]][] = [
      ["network(TypeError·cause에 비밀)", () => Promise.reject(Object.assign(new TypeError(`fetch failed ${POISON}`), { cause: new Error(POISON) })), "network"],
      ["network(redirect 거부)", () => Promise.reject(new TypeError("fetch failed", { cause: new Error(`redirect mode is set to error: ${POISON}`) })), "network"],
      ["timeout(TimeoutError 메시지에 비밀)", () => Promise.reject(poisonedError("TimeoutError")), "timeout"],
      ["timeout(AbortError)", () => Promise.reject(poisonedError("AbortError")), "timeout"],
      ["network(본문 읽기 실패)", () => Promise.resolve({ ok: true, status: 200, text: () => Promise.reject(new Error(POISON)) } as unknown as Response), "network"],
      ["invalid_response(2xx 본문에 비밀)", () => Promise.resolve(json(200, { message: POISON, requestId: 7 })), "invalid_response"],
      ["invalid_response(2xx JSON 아님)", () => Promise.resolve(new Response(`<html>${POISON}`, { status: 200 })), "invalid_response"],
      ["rejected(400 message·detail·fieldErrors에 비밀)", () => Promise.resolve(json(400, { error: { errorCode: "InvalidParameter", message: POISON, detail: POISON, fieldErrors: { "recipients[0].address": POISON, [TO]: POISON } } })), "rejected"],
      ["rejected(코드가 비밀 문자열 — 바깥 위치)", () => Promise.resolve(json(400, { errorCode: SECRET, code: TO })), "rejected"],
      ["rejected(error.errorCode가 비밀 키)", () => Promise.resolve(json(400, { error: { errorCode: SECRET } })), "rejected"],
      ["auth(error.errorCode가 Access Key)", () => Promise.resolve(json(403, { error: { errorCode: ACCESS } })), "auth"],
      ["rejected(error.errorCode가 수신 주소)", () => Promise.resolve(json(400, { error: { errorCode: TO } })), "rejected"],
      ["auth(401 본문에 비밀)", () => Promise.resolve(json(401, { error: { errorCode: "Unauthorized", message: POISON } })), "auth"],
      ["server(429 빈도 제한 본문에 비밀)", () => Promise.resolve(json(429, { error: { errorCode: "ThrottlingExceeded", message: POISON } })), "server"],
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

    it("code는 error.errorCode의 영문/숫자 코드만 남고, 키와 겹치거나 형식이 다르면 버린다", async () => {
      expect((await sendCatching(() => Promise.resolve(json(400, { errorCode: SECRET })))).code).toBeNull();
      expect((await sendCatching(() => Promise.resolve(json(400, { error: { errorCode: SECRET } })))).code).toBeNull();
      expect((await sendCatching(() => Promise.resolve(json(400, { error: { errorCode: SECRET.slice(0, 20) } })))).code).toBeNull();
      expect((await sendCatching(() => Promise.resolve(json(400, { error: { errorCode: TO } })))).code).toBeNull();
      expect((await sendCatching(() => Promise.resolve(json(400, { error: { errorCode: "Invalid Parameter" } })))).code).toBeNull();
      expect((await sendCatching(() => Promise.resolve(json(400, { error: { errorCode: "InvalidParameter" } })))).code).toBe("InvalidParameter");
    });
  });

  it("리다이렉트를 따라가지 않는다 — 실제 fetch로 307 응답 시 network, 이동 대상에는 요청이 가지 않는다", async () => {
    const hits: { url: string; headers: IncomingMessage["headers"] }[] = [];
    const server = createServer((req, res) => {
      hits.push({ url: req.url ?? "", headers: req.headers });
      if (req.url === PATH) {
        res.writeHead(307, { Location: "/leak" });
        res.end();
        return;
      }
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ requestId: "LEAKED", requestCount: 1 }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const local: NcpMailerConfig = { ...config(), requestUrl: `http://127.0.0.1:${port}${PATH}` };
      const client = createNcpMailClient({ config: local, nowMs: () => 1700000000000 });
      const error = await client.send({ to: TO, title: "제목", body: BODY_SECRET_LINK }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(NcpMailError);
      expect((error as NcpMailError).kind).toBe("network");
      // 실제 fetch도 serviceId의 콜론을 인코딩하지 않고 그대로 보낸다(서명 경로와 같은 문자열).
      expect(hits.map((hit) => hit.url)).toEqual([PATH]);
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
