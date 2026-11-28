import { createHmac, hkdfSync } from "node:crypto";

/**
 * 빌링키 지문(결제 3-2 §2): `HMAC_SHA256(HKDF(BILLING_ENCRYPTION_KEY, "billing_key_fingerprint"), billingKey)` hex 64자.
 * 빌링키는 무작위 IV AES-GCM으로만 저장돼 암호문으로 행을 찾을 수 없다 → BILLING_DELETED 웹훅의 billingKey로 카드를 찾는 데 쓴다.
 * 지문 키는 암호화 키에서 파생하므로 암호화 키를 바꾸면 다시 계산해야 한다(위험 R7). 빌링키·키는 결과 밖으로 내보내지 않는다.
 */
export const FINGERPRINT_INFO = "billing_key_fingerprint";

export type BillingKeyFingerprinter = (billingKey: string) => string;

export function createBillingKeyFingerprinter(encryptionKey: Buffer): BillingKeyFingerprinter {
  if (encryptionKey.length !== 32) throw new Error("[billingKeyFingerprint] 암호화 키 길이가 올바르지 않습니다.");
  const key = Buffer.from(hkdfSync("sha256", encryptionKey, Buffer.alloc(0), FINGERPRINT_INFO, 32));
  return (billingKey) => createHmac("sha256", key).update(billingKey, "utf8").digest("hex");
}
