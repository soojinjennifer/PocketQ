/**
 * 어댑터 계약 테스트(계획 §3.4-1b, §7 "서명"·"bundle·환경·상품"): **실제** `@apple/app-store-server-library` SignedDataVerifier에
 * 테스트 전용 루트를 주입하고 테스트 PKI로 서명한 JWS를 검증시킨다. 온라인 검사(OCSP)는 끈다 — 네트워크 호출 없음.
 */
import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  flipSignatureByte,
  notificationPayload,
  ROGUE_ROOT_DER,
  signJws,
  SIGNERS,
  tamperPayload,
  TEST_APP_APPLE_ID,
  TEST_BUNDLE_ID,
  TEST_ROOT_DER,
  transactionPayload,
  type TransactionFields,
} from "../../../test-support/apple/appleJwsFixtures";
import { evaluateAppleConfig, type AppleEnvInput } from "./appleConfig";
import { createLibraryVerifier, peekJwsPayload } from "./appleLibraryAdapter";
import { AppleVerificationError, type AppleEnvironment } from "./applePorts";
import { loadAppleRootCertificates, sha256Hex } from "./appleRootCertificates";

const SIGNED_AT = new Date("2027-01-15T05:00:00Z");

function tx(overrides: Partial<TransactionFields> = {}): Record<string, unknown> {
  return transactionPayload({
    transactionId: "2000000000000001",
    originalTransactionId: "2000000000000001",
    purchaseDate: new Date("2027-01-15T05:00:00Z"),
    expiresDate: new Date("2027-02-15T05:00:00Z"),
    signedDate: SIGNED_AT,
    appAccountToken: "11111111-1111-4111-8111-111111111111",
    ...overrides,
  });
}

function verifier(accepted: readonly AppleEnvironment[] = ["Production", "Sandbox"], roots: Buffer[] = [TEST_ROOT_DER]) {
  return createLibraryVerifier({ rootCertificates: roots, bundleId: TEST_BUNDLE_ID, appAppleId: TEST_APP_APPLE_ID, acceptedEnvironments: accepted, onlineChecks: false });
}

async function reasonOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "passed";
  } catch (error) {
    if (error instanceof AppleVerificationError) return error.reason;
    throw error;
  }
}

describe("Apple 어댑터 — 서명 검증(실제 라이브러리, 테스트 루트)", () => {
  it("정상 체인·서명은 통과하고 우리 타입으로 디코딩된다(price는 milliunits 그대로)", async () => {
    const decoded = await verifier().verifyTransaction(signJws(tx()));
    expect(decoded).toMatchObject({
      transactionId: "2000000000000001",
      originalTransactionId: "2000000000000001",
      bundleId: TEST_BUNDLE_ID,
      environment: "Sandbox",
      type: "Auto-Renewable Subscription",
      priceMilli: 27_000_000,
      currency: "KRW",
      appAccountToken: "11111111-1111-4111-8111-111111111111",
    });
    expect(decoded.signedDate).toEqual(SIGNED_AT);
  });

  it("Production 거래도 Production 검증기(appAppleId 포함)로 통과한다", async () => {
    await expect(verifier().verifyTransaction(signJws(tx({ environment: "Production" })))).resolves.toMatchObject({ environment: "Production" });
  });

  it.each([
    ["다른 루트(rogue) 체인", () => signJws(tx(), SIGNERS.rogue), "signature"],
    ["리프 OID 누락", () => signJws(tx(), SIGNERS.leafWithoutOid), "signature"],
    ["중간 OID 누락", () => signJws(tx(), SIGNERS.intermediateWithoutOid), "signature"],
    ["서명 바이트 1개 변조", () => flipSignatureByte(signJws(tx())), "signature"],
    ["x5c 누락", () => signJws(tx(), SIGNERS.valid, { x5c: undefined }), "chain"],
    ["x5c 2개(루트 빠짐)", () => signJws(tx(), SIGNERS.valid, { x5c: SIGNERS.valid.chain.slice(0, 2) }), "chain"],
    ["리프 유효 기간 밖 signedDate(2020)", () => signJws(tx({ signedDate: new Date("2020-01-01T00:00:00Z") })), "chain"],
    ["alg HS256", () => signJws(tx(), { ...SIGNERS.valid, alg: "HS256" }), "signature"],
    ["payload 위조(서명 그대로, 금액 변경)", () => tamperPayload(signJws(tx()), { price: 1 }), "signature"],
  ])("%s → 거부(%s)", async (_label, make, reason) => {
    expect(await reasonOf(verifier().verifyTransaction(make()))).toBe(reason);
  });

  it("검증기에 rogue 루트만 주면 정상 Apple(테스트) 체인도 거부한다", async () => {
    expect(await reasonOf(verifier(["Sandbox"], [ROGUE_ROOT_DER]).verifyTransaction(signJws(tx())))).toBe("signature");
  });

  it("다른 bundleId → bundle", async () => {
    expect(await reasonOf(verifier().verifyTransaction(signJws(tx({ bundleId: "com.other.app" }))))).toBe("bundle");
  });

  it("받아들이지 않는 환경: Production만 허용이면 Sandbox 거래 거부", async () => {
    expect(await reasonOf(verifier(["Production"]).verifyTransaction(signJws(tx())))).toBe("environment");
  });

  it.each(["Xcode", "LocalTesting"] as const)("%s 환경은 라이브러리에 넘기기 전에 거부한다(라이브러리는 이 환경의 서명 검증을 건너뛴다)", async (environment) => {
    // 서명조차 없는(아무 키로 만든) JWS여도 통과하면 안 된다.
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const forged = signJws(tx({ environment }), { key: privateKey, chain: [] });
    expect(await reasonOf(verifier().verifyTransaction(forged))).toBe("environment");
  });

  it("환경 선택용 사전 디코딩을 속여도(서명 뒤 environment 조작) 최종 검증에서 거부", async () => {
    const forged = tamperPayload(signJws(tx({ environment: "Sandbox" })), { environment: "Production" });
    expect(peekJwsPayload(forged)?.["environment"]).toBe("Production");
    expect(await reasonOf(verifier().verifyTransaction(forged))).toBe("signature");
  });

  it("필수 필드 없는 payload → malformed", async () => {
    const payload = tx();
    delete payload["originalTransactionId"];
    expect(await reasonOf(verifier().verifyTransaction(signJws(payload)))).toBe("malformed");
  });

  it("알림: 본문과 안의 거래·renewalInfo까지 검증한다", async () => {
    const signedTx = signJws(tx());
    const payload = notificationPayload({ notificationType: "SUBSCRIBED", subtype: "INITIAL_BUY", notificationUUID: "uuid-1", signedDate: SIGNED_AT, status: 1, signedTransactionInfo: signedTx });
    const n = await verifier().verifyNotification(signJws(payload));
    expect(n).toMatchObject({ notificationUUID: "uuid-1", notificationType: "SUBSCRIBED", subtype: "INITIAL_BUY", environment: "Sandbox", status: 1, isSummary: false });
    expect(n.transaction?.originalTransactionId).toBe("2000000000000001");
    // 저장용 payload에는 서명 문자열이 없다.
    expect(JSON.stringify(n.payload)).not.toContain(signedTx);
  });

  it("알림 안의 거래가 위조(rogue)면 알림 전체를 거부한다", async () => {
    const payload = notificationPayload({ notificationType: "DID_RENEW", notificationUUID: "uuid-2", signedDate: SIGNED_AT, signedTransactionInfo: signJws(tx(), SIGNERS.rogue) });
    expect(await reasonOf(verifier().verifyNotification(signJws(payload)))).toBe("signature");
  });

  it("Production 알림의 appAppleId가 다르면 bundle", async () => {
    const payload = notificationPayload({ notificationType: "TEST", notificationUUID: "uuid-3", signedDate: SIGNED_AT, environment: "Production", appAppleId: 999 });
    expect(await reasonOf(verifier().verifyNotification(signJws(payload)))).toBe("bundle");
  });
});

describe("Apple 설정(evaluateAppleConfig) — 기본 닫힘", () => {
  const key = Buffer.from(generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString()).toString("base64");
  const rsaKey = Buffer.from(generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString()).toString("base64");
  const base: AppleEnvInput = {
    enabled: true,
    bundleId: TEST_BUNDLE_ID,
    appAppleId: "1234567890",
    keyId: "KEY",
    issuerId: "ISSUER",
    privateKeyBase64: key,
    acceptedEnvironments: "",
    sandboxAllowedUserIds: [],
    onlineChecks: true,
  };
  const roots = () => ({ ok: true as const, certificates: [TEST_ROOT_DER] });

  it.each([
    ["스위치 꺼짐", { enabled: false }, "switch_off"],
    ["Bundle ID 없음", { bundleId: " " }, "bundle_id_missing"],
    ["키 없음", { privateKeyBase64: "" }, "api_key_missing"],
    ["키 형식 아님", { privateKeyBase64: Buffer.from("not a key").toString("base64") }, "private_key_invalid"],
    ["RSA 키", { privateKeyBase64: rsaKey }, "private_key_invalid"],
    ["모르는 환경", { acceptedEnvironments: "Production,Xcode" }, "environments_invalid"],
    ["Production인데 App Apple ID 없음", { appAppleId: "" }, "app_apple_id_missing"],
  ])("%s → 닫힘(%s)", (_label, patch, reason) => {
    const result = evaluateAppleConfig({ ...base, ...patch }, roots);
    expect(result).toEqual({ ok: false, reason });
  });

  it("스위치가 꺼져 있으면 루트 인증서를 읽지도 않는다", () => {
    let reads = 0;
    evaluateAppleConfig({ ...base, enabled: false }, () => {
      reads += 1;
      return roots();
    });
    expect(reads).toBe(0);
  });

  it("비우면 Production만, Sandbox만이면 App Apple ID 없이도 열린다", () => {
    const prod = evaluateAppleConfig(base, roots);
    expect(prod.ok && prod.config.acceptedEnvironments).toEqual(["Production"]);
    const sandbox = evaluateAppleConfig({ ...base, appAppleId: "", acceptedEnvironments: "Sandbox" }, roots);
    expect(sandbox.ok && sandbox.config.appAppleId).toBeNull();
  });

  it("루트 인증서 문제는 그대로 닫힘 이유가 된다", () => {
    expect(evaluateAppleConfig(base, () => ({ ok: false, reason: "root_cert_fingerprint_mismatch" }))).toEqual({ ok: false, reason: "root_cert_fingerprint_mismatch" });
  });
});

describe("Apple 루트 인증서 로더 — 지문 고정(DA-5)", () => {
  it("지문이 같으면 로드, 다르면 닫힘, 파일이 없으면 닫힘", () => {
    const pinned = [{ file: "root.cer", sha256: sha256Hex(TEST_ROOT_DER) }];
    expect(loadAppleRootCertificates("/x", pinned, () => TEST_ROOT_DER)).toEqual({ ok: true, certificates: [TEST_ROOT_DER] });
    expect(loadAppleRootCertificates("/x", pinned, () => ROGUE_ROOT_DER)).toEqual({ ok: false, reason: "root_cert_fingerprint_mismatch" });
    expect(
      loadAppleRootCertificates("/x", pinned, () => {
        throw new Error("ENOENT");
      }),
    ).toEqual({ ok: false, reason: "root_cert_missing" });
  });

  it("저장소 기본 폴더에 Apple 루트가 없으면(오너가 아직 두지 않음) root_cert_missing으로 닫힌다", () => {
    const result = loadAppleRootCertificates();
    if (!result.ok) expect(result.reason).toBe("root_cert_missing");
    else expect(result.certificates.length).toBe(1);
  });
});
