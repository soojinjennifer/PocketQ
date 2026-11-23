import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * 애플리케이션 레벨 암호화(L1_BILLING §6.4) — 빌링키·보호자 연락처. Node 내장 crypto만 쓴다.
 *
 * - aes-256-gcm, 12바이트 무작위 IV, 16바이트 인증 태그
 * - 저장 형식 `v1:<iv>:<tag>:<ciphertext>`(각 base64url)
 * - AAD로 용도와 소유자를 묶는다: `"billing_key:" + userId`, `"guardian_contact:" + guardianConsentId`.
 *   다른 사용자 행으로 암호문을 옮기면 복호화가 실패한다.
 * - 키는 env `BILLING_ENCRYPTION_KEY`(base64, 정확히 32바이트). 형식이 틀리면 `parseEncryptionKey`가 null → 결제 닫힘.
 */

const VERSION = "v1";
const IV_BYTES = 12;
const KEY_BYTES = 32;

export class SecretBoxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretBoxError";
  }
}

/** base64(표준 또는 url-safe) 32바이트 키. 아니면 null(값은 로그에 남기지 않는다). */
export function parseEncryptionKey(raw: string): Buffer | null {
  const trimmed = raw.trim();
  if (trimmed === "" || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(trimmed)) return null;
  const key = Buffer.from(trimmed.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  return key.length === KEY_BYTES ? key : null;
}

export function billingKeyAad(userId: string): string {
  return `billing_key:${userId}`;
}

export function guardianContactAad(guardianConsentId: string): string {
  return `guardian_contact:${guardianConsentId}`;
}

export interface SecretBox {
  seal(plaintext: string, aad: string): string;
  open(sealed: string, aad: string): string;
}

export function createSecretBox(key: Buffer): SecretBox {
  if (key.length !== KEY_BYTES) throw new SecretBoxError("암호화 키 길이가 올바르지 않습니다.");
  return {
    seal(plaintext, aad) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(Buffer.from(aad, "utf8"));
      const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      const tag = cipher.getAuthTag();
      return [VERSION, iv.toString("base64url"), tag.toString("base64url"), ciphertext.toString("base64url")].join(":");
    },
    open(sealed, aad) {
      const parts = sealed.split(":");
      if (parts.length !== 4 || parts[0] !== VERSION) throw new SecretBoxError("암호문 형식이 올바르지 않습니다.");
      const [, ivText = "", tagText = "", ctText = ""] = parts;
      const iv = Buffer.from(ivText, "base64url");
      const tag = Buffer.from(tagText, "base64url");
      if (iv.length !== IV_BYTES || tag.length !== 16) throw new SecretBoxError("암호문 형식이 올바르지 않습니다.");
      try {
        const decipher = createDecipheriv("aes-256-gcm", key, iv);
        decipher.setAAD(Buffer.from(aad, "utf8"));
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(Buffer.from(ctText, "base64url")), decipher.final()]).toString("utf8");
      } catch {
        // 원인(키 불일치·AAD 불일치·변조)을 구분하지 않는다 — 암호문·키를 오류에 싣지 않는다.
        throw new SecretBoxError("복호화에 실패했습니다.");
      }
    },
  };
}
