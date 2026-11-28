/**
 * 테스트 전용 Apple JWS 생성기(계획 §3.4-3). `node:crypto`만 쓴다(새 의존성 0). **운영에 쓰지 않는다.**
 * 헤더 `{alg:"ES256", x5c:[leaf, intermediate, root]}`, 서명은 ES256(ieee-p1363 = JWS r||s).
 * 인증서·키는 `generateTestPki.sh`로 만든 `pki/`·`pki-rogue/`(테스트 전용, 2026-11-28부터 20년)를 읽는다.
 * 라이브러리는 온라인 검사를 끄면 payload `signedDate` 기준으로 인증서 유효 기간을 보므로 fixture의 signedDate는 그 기간 안이어야 한다.
 */
import { createPrivateKey, sign, X509Certificate, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

function pem(dir: string, name: string): string {
  return readFileSync(join(HERE, dir, name), "utf8");
}

function der(dir: string, name: string): Buffer {
  return new X509Certificate(pem(dir, name)).raw;
}

export interface TestSigner {
  key: KeyObject;
  /** x5c 순서: leaf, intermediate, root (DER base64). */
  chain: string[];
  /** alg 헤더를 바꿔 끼울 때(실패 케이스). */
  alg?: string;
}

function signer(dir: string, leaf: string, intermediate: string): TestSigner {
  return {
    key: createPrivateKey(pem(dir, leaf.replace(".cert.pem", ".key.pem"))),
    chain: [der(dir, leaf), der(dir, intermediate), der(dir, "root.cert.pem")].map((b) => b.toString("base64")),
  };
}

/** 테스트 루트(검증기에 주입하는 신뢰 루트). */
export const TEST_ROOT_DER: Buffer = der("pki", "root.cert.pem");
export const ROGUE_ROOT_DER: Buffer = der("pki-rogue", "root.cert.pem");

export const SIGNERS = {
  valid: signer("pki", "leaf.cert.pem", "intermediate.cert.pem"),
  rogue: signer("pki-rogue", "leaf.cert.pem", "intermediate.cert.pem"),
  leafWithoutOid: signer("pki", "leaf-noid.cert.pem", "intermediate.cert.pem"),
  intermediateWithoutOid: signer("pki", "leaf-under-noid.cert.pem", "intermediate-noid.cert.pem"),
} as const;

function b64url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

export function signJws(payload: Record<string, unknown>, s: TestSigner = SIGNERS.valid, headerOverride: Record<string, unknown> = {}): string {
  const header = { alg: s.alg ?? "ES256", x5c: s.chain, ...headerOverride };
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const signature = sign("sha256", Buffer.from(input), { key: s.key, dsaEncoding: "ieee-p1363" });
  return `${input}.${b64url(signature)}`;
}

/** payload만 바꾸고 서명은 그대로 둔 위조 JWS. */
export function tamperPayload(jws: string, patch: Record<string, unknown>): string {
  const [header, payload, signature] = jws.split(".");
  const decoded = JSON.parse(Buffer.from(payload ?? "", "base64url").toString("utf8")) as Record<string, unknown>;
  return `${header}.${b64url(JSON.stringify({ ...decoded, ...patch }))}.${signature}`;
}

/** 서명 바이트 1개를 바꾼 JWS. */
export function flipSignatureByte(jws: string): string {
  const [header, payload, signature] = jws.split(".");
  const bytes = Buffer.from(signature ?? "", "base64url");
  bytes[0] = (bytes[0] ?? 0) ^ 0xff;
  return `${header}.${payload}.${bytes.toString("base64url")}`;
}

export const TEST_BUNDLE_ID = "com.pocketq.test";
export const TEST_APP_APPLE_ID = 1234567890;
export const TEST_PRODUCT_ID = "pocketq.basic.monthly.test";

export interface TransactionFields {
  transactionId: string;
  originalTransactionId: string;
  environment?: "Production" | "Sandbox" | "Xcode" | "LocalTesting";
  bundleId?: string;
  productId?: string;
  type?: string;
  purchaseDate: Date;
  expiresDate: Date;
  signedDate: Date;
  appAccountToken?: string | null;
  inAppOwnershipType?: string;
  revocationDate?: Date | null;
  revocationReason?: number | null;
  transactionReason?: string;
  /** milliunits. 기본 27,000원 = 27000000. */
  price?: number;
  currency?: string;
}

export function transactionPayload(f: TransactionFields): Record<string, unknown> {
  return {
    transactionId: f.transactionId,
    originalTransactionId: f.originalTransactionId,
    webOrderLineItemId: `wol-${f.transactionId}`,
    bundleId: f.bundleId ?? TEST_BUNDLE_ID,
    productId: f.productId ?? TEST_PRODUCT_ID,
    subscriptionGroupIdentifier: "21000000",
    purchaseDate: f.purchaseDate.getTime(),
    originalPurchaseDate: f.purchaseDate.getTime(),
    expiresDate: f.expiresDate.getTime(),
    quantity: 1,
    type: f.type ?? "Auto-Renewable Subscription",
    ...(f.appAccountToken ? { appAccountToken: f.appAccountToken } : {}),
    inAppOwnershipType: f.inAppOwnershipType ?? "PURCHASED",
    signedDate: f.signedDate.getTime(),
    ...(f.revocationDate ? { revocationDate: f.revocationDate.getTime(), revocationReason: f.revocationReason ?? 0 } : {}),
    environment: f.environment ?? "Sandbox",
    transactionReason: f.transactionReason ?? "PURCHASE",
    storefront: "KOR",
    storefrontId: "143466",
    price: f.price ?? 27_000_000,
    currency: f.currency ?? "KRW",
  };
}

export interface RenewalFields {
  originalTransactionId: string;
  environment?: "Production" | "Sandbox";
  autoRenewStatus: 0 | 1;
  signedDate: Date;
  gracePeriodExpiresDate?: Date | null;
  isInBillingRetryPeriod?: boolean;
  productId?: string;
}

export function renewalPayload(f: RenewalFields): Record<string, unknown> {
  return {
    originalTransactionId: f.originalTransactionId,
    autoRenewProductId: f.productId ?? TEST_PRODUCT_ID,
    productId: f.productId ?? TEST_PRODUCT_ID,
    autoRenewStatus: f.autoRenewStatus,
    ...(f.isInBillingRetryPeriod !== undefined ? { isInBillingRetryPeriod: f.isInBillingRetryPeriod } : {}),
    ...(f.gracePeriodExpiresDate ? { gracePeriodExpiresDate: f.gracePeriodExpiresDate.getTime() } : {}),
    signedDate: f.signedDate.getTime(),
    environment: f.environment ?? "Sandbox",
  };
}

export interface NotificationFields {
  notificationType: string;
  subtype?: string | null;
  notificationUUID: string;
  signedDate: Date;
  environment?: "Production" | "Sandbox";
  bundleId?: string;
  appAppleId?: number;
  status?: number;
  signedTransactionInfo?: string | null;
  signedRenewalInfo?: string | null;
}

export function notificationPayload(f: NotificationFields): Record<string, unknown> {
  return {
    notificationType: f.notificationType,
    ...(f.subtype ? { subtype: f.subtype } : {}),
    notificationUUID: f.notificationUUID,
    version: "2.0",
    signedDate: f.signedDate.getTime(),
    data: {
      environment: f.environment ?? "Sandbox",
      bundleId: f.bundleId ?? TEST_BUNDLE_ID,
      appAppleId: f.appAppleId ?? TEST_APP_APPLE_ID,
      bundleVersion: "1",
      ...(f.status !== undefined ? { status: f.status } : {}),
      ...(f.signedTransactionInfo ? { signedTransactionInfo: f.signedTransactionInfo } : {}),
      ...(f.signedRenewalInfo ? { signedRenewalInfo: f.signedRenewalInfo } : {}),
    },
  };
}
