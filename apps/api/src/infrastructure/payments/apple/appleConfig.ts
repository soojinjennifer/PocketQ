import { createPrivateKey } from "node:crypto";
import { APPLE_ENVIRONMENTS, type AppleEnvironment } from "./applePorts";
import type { RootCertificateResult } from "./appleRootCertificates";

/**
 * Apple 서버 기능 열림 판정(계획 §3.2, `checkoutAvailability.evaluateCheckoutConfig`와 같은 패턴). **기본 닫힘.**
 * 1. env `APPLE_IAP_SERVER_ENABLED === "true"`
 * 2. Bundle ID, API 키(Key ID·Issuer ID·.p8 base64)가 있고 .p8이 EC 개인키다
 * 3. 받아들일 환경 목록이 Production·Sandbox 중에서만 1개 이상(비우면 Production). Production이 있으면 App Apple ID(숫자)가 필요하다
 * 4. 루트 인증서(지문 고정)가 로드됐다
 * 닫힘 이유는 로그용 코드만 남기고 키 값은 절대 남기지 않는다.
 */

export type AppleClosedReason =
  | "switch_off"
  | "bundle_id_missing"
  | "api_key_missing"
  | "private_key_invalid"
  | "environments_invalid"
  | "app_apple_id_missing"
  | "root_cert_missing"
  | "root_cert_fingerprint_mismatch"
  | "root_cert_invalid";

export interface AppleEnvInput {
  enabled: boolean;
  bundleId: string;
  appAppleId: string;
  keyId: string;
  issuerId: string;
  privateKeyBase64: string;
  acceptedEnvironments: string;
  sandboxAllowedUserIds: readonly string[];
  onlineChecks: boolean;
}

export interface AppleRuntimeConfig {
  bundleId: string;
  appAppleId: number | null;
  keyId: string;
  issuerId: string;
  /** .p8 PEM. 로그·응답에 넣지 않는다. */
  privateKeyPem: string;
  acceptedEnvironments: readonly AppleEnvironment[];
  sandboxAllowedUserIds: ReadonlySet<string>;
  onlineChecks: boolean;
  rootCertificates: Buffer[];
}

export type AppleConfigResult = { ok: true; config: AppleRuntimeConfig } | { ok: false; reason: AppleClosedReason };

export const APPLE_CLOSED: AppleConfigResult = { ok: false, reason: "switch_off" };

function parseEnvironments(raw: string): AppleEnvironment[] | null {
  const items = raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
  if (items.length === 0) return ["Production"];
  const result: AppleEnvironment[] = [];
  for (const item of items) {
    const match = APPLE_ENVIRONMENTS.find((env) => env === item);
    if (!match) return null;
    if (!result.includes(match)) result.push(match);
  }
  return result;
}

function decodePrivateKey(base64: string): string | null {
  const trimmed = base64.trim();
  if (trimmed === "" || !/^[A-Za-z0-9+/=\s]+$/.test(trimmed)) return null;
  const pem = Buffer.from(trimmed, "base64").toString("utf8");
  if (!pem.includes("-----BEGIN PRIVATE KEY-----")) return null;
  try {
    const key = createPrivateKey(pem);
    return key.asymmetricKeyType === "ec" ? pem : null;
  } catch {
    return null;
  }
}

/** `loadRoots`는 env 쪽이 통과했을 때만 부른다(닫혀 있으면 파일을 읽지 않는다). */
export function evaluateAppleConfig(input: AppleEnvInput, loadRoots: () => RootCertificateResult): AppleConfigResult {
  if (!input.enabled) return APPLE_CLOSED;
  const bundleId = input.bundleId.trim();
  if (bundleId === "") return { ok: false, reason: "bundle_id_missing" };
  const keyId = input.keyId.trim();
  const issuerId = input.issuerId.trim();
  if (keyId === "" || issuerId === "" || input.privateKeyBase64.trim() === "") return { ok: false, reason: "api_key_missing" };
  const privateKeyPem = decodePrivateKey(input.privateKeyBase64);
  if (!privateKeyPem) return { ok: false, reason: "private_key_invalid" };
  const acceptedEnvironments = parseEnvironments(input.acceptedEnvironments);
  if (!acceptedEnvironments) return { ok: false, reason: "environments_invalid" };
  const appAppleIdRaw = input.appAppleId.trim();
  const appAppleId = /^\d+$/.test(appAppleIdRaw) && Number.isSafeInteger(Number(appAppleIdRaw)) ? Number(appAppleIdRaw) : null;
  if (acceptedEnvironments.includes("Production") && appAppleId === null) return { ok: false, reason: "app_apple_id_missing" };
  const roots = loadRoots();
  if (!roots.ok) return { ok: false, reason: roots.reason };
  return {
    ok: true,
    config: {
      bundleId,
      appAppleId,
      keyId,
      issuerId,
      privateKeyPem,
      acceptedEnvironments,
      sandboxAllowedUserIds: new Set(input.sandboxAllowedUserIds),
      onlineChecks: input.onlineChecks,
      rootCertificates: roots.certificates,
    },
  };
}

/** 샌드박스 거래가 권한을 줄 수 있는지(Q26): Production은 항상, Sandbox는 허용 목록 사용자만. */
export function entitlementAllowed(config: AppleRuntimeConfig, environment: AppleEnvironment, userId: string): boolean {
  return environment === "Production" || config.sandboxAllowedUserIds.has(userId);
}
