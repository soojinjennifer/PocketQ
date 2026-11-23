import { createHash, randomBytes, randomUUID } from "node:crypto";

/**
 * 1회용 링크 토큰·해시·식별자(L1_BILLING §4.5·§6.1). 원문 토큰은 메일(발송기)로만 나가고 DB에는 sha256 해시만 저장한다.
 */

/** 보호자 동의·철회 토큰: 32바이트(256비트) 무작위, base64url(43자). L1 §4.5 "128비트 이상". */
export function generateLinkToken(): string {
  return randomBytes(32).toString("base64url");
}

/** sha256 hex. 토큰·authKey 비교·조회용(원문 저장 금지). */
export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** 형식만 검사한다(43자 base64url). 길이가 다른 경로 값은 DB를 조회하지 않고 404. */
export function isLinkTokenShape(value: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(value);
}

/**
 * 토스 orderId: 6~64자 영문 대소문자·숫자·`-`·`_`(토스 API 레퍼런스 확인, https://docs.tosspayments.com/reference).
 * DB check `^[A-Za-z0-9_-]{6,64}$`와 같다. 형식: `pq_<kind 1글자>_<32자 hex>` = 37자.
 */
export function generateOrderId(kind: "initial" | "retry" | "renewal"): string {
  const prefix = kind === "initial" ? "i" : kind === "retry" ? "r" : "n";
  return `pq_${prefix}_${randomUUID().replace(/-/g, "")}`;
}

export function isValidOrderId(value: string): boolean {
  return /^[A-Za-z0-9_-]{6,64}$/.test(value);
}

/** customerKey(L1 §6.2): UUID v4. 이메일·user_id를 쓰지 않는다. */
export function generateCustomerKey(): string {
  return randomUUID();
}
