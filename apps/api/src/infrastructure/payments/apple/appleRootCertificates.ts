import { createHash, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Apple 루트 인증서 로더(DA-5, 계획 §3.3). 공개 인증서(비밀 아님)를 `apps/api/resources/apple-pki/`에서 읽고,
 * 파일의 SHA-256 지문을 아래에 고정한 값과 비교한다. 파일이 없거나 지문이 다르면 Apple 기능을 닫는다(`apple_config_invalid`).
 *
 * 저장소에는 인증서 바이트를 만들어 넣지 않았다 — 오너가 https://www.apple.com/certificateauthority/ 에서 받은
 * `AppleRootCA-G3.cer`(DER)를 그 폴더에 두고, 받은 파일의 지문이 아래 값과 같은지 직접 확인한다(docs/DEPLOYMENT.md "Apple 3A").
 * 고정 지문은 Apple PKI 페이지에 공개된 값을 옮긴 것이며 [오너 확인 필요]: 다르면 파일이 아니라 이 상수를 의심하고 Apple 페이지로 다시 확인한다.
 * 지문이 틀리면 열리지 않을 뿐(닫힘으로 실패) 잘못 열리지는 않는다.
 */
export interface PinnedRootCertificate {
  file: string;
  /** DER 바이트의 SHA-256(대문자 16진수, 구분자 없음). */
  sha256: string;
}

export const APPLE_ROOT_CERTIFICATES: readonly PinnedRootCertificate[] = [
  // Apple Root CA - G3 (StoreKit 2·App Store Server API JWS 체인의 루트)
  { file: "AppleRootCA-G3.cer", sha256: "63343ABFB89A6A03EBB57E9B3F5FA7BE7C4F5C756F3017B3A8C488C3653E9179" },
];

export function defaultAppleRootCertDir(): string {
  // src/infrastructure/payments/apple → apps/api/resources/apple-pki (빌드 산출물 dist/…에서도 같은 깊이)
  return resolve(dirname(fileURLToPath(import.meta.url)), "../../../../resources/apple-pki");
}

export type RootCertificateResult = { ok: true; certificates: Buffer[] } | { ok: false; reason: "root_cert_missing" | "root_cert_fingerprint_mismatch" | "root_cert_invalid" };

export function sha256Hex(der: Buffer): string {
  return createHash("sha256").update(der).digest("hex").toUpperCase();
}

/** 고정 목록의 파일을 읽어 지문을 확인한다. 하나라도 문제가 있으면 닫힘. 테스트는 이 함수를 쓰지 않고 테스트 루트를 주입한다. */
export function loadAppleRootCertificates(
  dir: string = defaultAppleRootCertDir(),
  pinned: readonly PinnedRootCertificate[] = APPLE_ROOT_CERTIFICATES,
  read: (path: string) => Buffer = (path) => readFileSync(path),
): RootCertificateResult {
  const certificates: Buffer[] = [];
  for (const entry of pinned) {
    let der: Buffer;
    try {
      der = read(join(dir, entry.file));
    } catch {
      return { ok: false, reason: "root_cert_missing" };
    }
    if (sha256Hex(der) !== entry.sha256.toUpperCase()) return { ok: false, reason: "root_cert_fingerprint_mismatch" };
    try {
      const cert = new X509Certificate(der);
      if (!cert.ca) return { ok: false, reason: "root_cert_invalid" };
    } catch {
      return { ok: false, reason: "root_cert_invalid" };
    }
    certificates.push(der);
  }
  return certificates.length > 0 ? { ok: true, certificates } : { ok: false, reason: "root_cert_missing" };
}
