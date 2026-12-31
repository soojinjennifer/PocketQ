import { describe, expect, it } from "vitest";
import { FakeIdentityVerifier } from "../../test-support/fakeIdentityVerifier";
import { createIdentityVerificationService } from "./identityVerificationService";
import { IdentityVerificationError, isAdultInKst } from "./identityVerifier";
import { createPortoneIdentityVerifier, type PortoneFetch } from "./portoneIdentityVerifier";

const SECRET = "test-portone-secret";
const NAME = "홍길동";
const NOW = new Date("2026-12-22T03:00:00.000Z"); // 12/22 12:00 KST

function respond(status: number, body: unknown): { fetchImpl: PortoneFetch; calls: Array<{ url: string; init: RequestInit }> } {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  return {
    calls,
    fetchImpl: (url, init) => {
      calls.push({ url, init });
      return Promise.resolve(new Response(typeof body === "string" ? body : JSON.stringify(body), { status }));
    },
  };
}

function verifier(fetchImpl: PortoneFetch, channelKey = "channel-key-danal") {
  return createPortoneIdentityVerifier({ apiSecret: SECRET, storeId: "store-abc", channelKey, fetchImpl, clock: () => NOW });
}

const VERIFIED = {
  status: "VERIFIED",
  id: "iv-001",
  channel: { key: "channel-key-danal", pgProvider: "DANAL" },
  verifiedCustomer: { name: "홍길동", phoneNumber: "01012345678", birthDate: "2007-12-22", ci: "CI-SECRET", di: "DI-SECRET" },
};

const VERIFIED_WITHOUT_CHANNEL = { status: VERIFIED.status, id: VERIFIED.id, verifiedCustomer: VERIFIED.verifiedCustomer };

describe("포트원 본인인증 조회", () => {
  it("GET /identity-verifications/{id}?storeId=…에 PortOne 인증 헤더로 조회하고, 리다이렉트를 따라가지 않는다 [계약 후 실제 응답으로 storeId 쿼리 확인 필요]", async () => {
    const { fetchImpl, calls } = respond(200, VERIFIED);
    await verifier(fetchImpl).verify("iv-001", NAME);
    expect(calls[0]?.url).toBe("https://api.portone.io/identity-verifications/iv-001?storeId=store-abc");
    expect(calls[0]?.init.method).toBe("GET");
    expect(calls[0]?.init.redirect).toBe("error");
    expect((calls[0]?.init.headers as Record<string, string>)["Authorization"]).toBe(`PortOne ${SECRET}`);
  });

  it("VERIFIED면 {verified, referenceId, isAdult, nameMatches}만 돌려준다 — 이름·전화·CI는 없다 [계약 후 실제 응답으로 channel.key·birthDate(YYYY-MM-DD) 모양 확인 필요]", async () => {
    const result = await verifier(respond(200, VERIFIED).fetchImpl).verify("iv-001", NAME);
    expect(result).toEqual({ verified: true, referenceId: "iv-001", isAdult: true, nameMatches: true });
    expect(JSON.stringify(result)).not.toMatch(/홍길동|0101234|CI-SECRET|DI-SECRET|2007/);
  });

  it.each([
    ["READY", { ...VERIFIED, status: "READY" }],
    ["FAILED", { ...VERIFIED, status: "FAILED" }],
    ["응답 id가 다름", { ...VERIFIED, id: "iv-other" }],
    ["채널 키가 다름", { ...VERIFIED, channel: { key: "other-channel" } }],
  ])("%s → 미확인", async (_name, body) => {
    expect(await verifier(respond(200, body).fetchImpl).verify("iv-001", NAME)).toEqual({ verified: false, referenceId: null, isAdult: null, nameMatches: null });
  });

  it.each([
    [404, "not_found"],
    [401, "auth"],
    [403, "auth"],
    [500, "provider"],
  ])("HTTP %s → %s 오류(시크릿은 메시지에 없다)", async (status, kind) => {
    const error = await verifier(respond(status, { type: "X", message: SECRET }).fetchImpl).verify("iv-001", NAME).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(IdentityVerificationError);
    expect((error as IdentityVerificationError).kind).toBe(kind);
    expect((error as Error).message).not.toContain(SECRET);
  });

  it("경로에 넣을 수 없는 id·설정 누락은 호출 전에 막는다", async () => {
    const { fetchImpl, calls } = respond(200, VERIFIED);
    await expect(verifier(fetchImpl).verify("../payments", NAME)).rejects.toMatchObject({ kind: "invalid_id" });
    await expect(createPortoneIdentityVerifier({ apiSecret: "", storeId: "s", channelKey: "", fetchImpl }).verify("iv-001", NAME)).rejects.toMatchObject({ kind: "not_configured" });
    expect(calls).toHaveLength(0);
  });

  it.each([
    ["channel 없음", VERIFIED_WITHOUT_CHANNEL],
    ["channel.key 없음", { ...VERIFIED, channel: { pgProvider: "DANAL" } }],
    ["channel.key 빈 문자열", { ...VERIFIED, channel: { key: "" } }],
  ])("채널 키를 설정했는데 응답에 %s → invalid_response로 거절(fail closed) [계약 후 실제 응답으로 channel.key 위치 확인 필요]", async (_name, body) => {
    await expect(verifier(respond(200, body).fetchImpl).verify("iv-001", NAME)).rejects.toMatchObject({ kind: "invalid_response" });
  });

  it("채널 키를 설정하지 않았으면 응답에 channel이 없어도 비교하지 않는다", async () => {
    expect(await verifier(respond(200, VERIFIED_WITHOUT_CHANNEL).fetchImpl, "").verify("iv-001", NAME)).toEqual({ verified: true, referenceId: "iv-001", isAdult: true, nameMatches: true });
  });

  it.each([
    ["같은 이름", "홍길동", "홍길동", true],
    ["공백·NFD 차이", "홍 길동".normalize("NFD"), " 홍길동 ", true],
    ["영문 대소문자 차이", "HONG GILDONG", "Hong Gildong", true],
    ["다른 이름", "홍길순", "홍길동", false],
    ["일부만 같음", "홍길동", "홍길", false],
    ["빈 이름", " ", "홍길동", null],
    ["이름 없음", undefined, "홍길동", null],
  ])("이름 비교: %s", async (_name, verifiedName, expectedName, nameMatches) => {
    const body = { ...VERIFIED, verifiedCustomer: { ...VERIFIED.verifiedCustomer, name: verifiedName } };
    expect((await verifier(respond(200, body).fetchImpl).verify("iv-001", expectedName)).nameMatches).toBe(nameMatches);
  });

  it("JSON이 아닌 응답은 invalid_response", async () => {
    await expect(verifier(respond(200, "<html>").fetchImpl).verify("iv-001", NAME)).rejects.toMatchObject({ kind: "invalid_response" });
  });
});

describe("isAdultInKst(만 19세, 한국 시간)", () => {
  it("생일 당일(KST)부터 성년", () => {
    // 2026-12-21T15:00Z = 12/22 00:00 KST
    expect(isAdultInKst("2007-12-22", new Date("2026-12-21T14:59:59.000Z"))).toBe(false);
    expect(isAdultInKst("2007-12-22", new Date("2026-12-21T15:00:00.000Z"))).toBe(true);
  });
  it("2월 29일생은 평년 3월 1일부터", () => {
    expect(isAdultInKst("2008-02-29", new Date("2027-02-28T03:00:00.000Z"))).toBe(false);
    expect(isAdultInKst("2008-02-29", new Date("2027-03-01T03:00:00.000Z"))).toBe(true);
  });
  it("형식이 틀리거나 없는 날짜는 null", () => {
    expect(isAdultInKst("2007-02-30", NOW)).toBeNull();
    expect(isAdultInKst("20071222", NOW)).toBeNull();
  });
});

describe("본인확인 서비스 스위치", () => {
  it("기본(off)이면 available=false이고 verify는 disabled — 업체를 부르지 않는다", async () => {
    const fake = new FakeIdentityVerifier().setResult("iv-1", { verified: true, referenceId: "iv-1", isAdult: true, nameMatches: true });
    const service = createIdentityVerificationService({ enabled: false, apiSecret: "s", storeId: "st", channelKey: "c" }, fake);
    expect(service.available).toBe(false);
    expect(service.publicConfig).toBeNull();
    await expect(service.verify("iv-1", NAME)).rejects.toMatchObject({ kind: "disabled" });
    expect(fake.calls).toHaveLength(0);
  });

  it("켜고 키가 있으면 열린다. 키가 없으면 켜도 닫힌다", async () => {
    const fake = new FakeIdentityVerifier().setResult("iv-1", { verified: true, referenceId: "iv-1", isAdult: false, nameMatches: true });
    const open = createIdentityVerificationService({ enabled: true, apiSecret: "s", storeId: "st", channelKey: "c" }, fake);
    expect(open.publicConfig).toEqual({ storeId: "st", channelKey: "c" });
    expect(await open.verify("iv-1", NAME)).toEqual({ verified: true, referenceId: "iv-1", isAdult: false, nameMatches: true });
    expect(createIdentityVerificationService({ enabled: true, apiSecret: "", storeId: "", channelKey: "" }).available).toBe(false);
  });
});
