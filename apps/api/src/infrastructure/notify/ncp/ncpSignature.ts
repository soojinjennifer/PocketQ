import { createHmac } from "node:crypto";

/**
 * NCP API Gateway 서명 v2(공식 문서 common-ncpapi) — SENS 메일 v2(`/mail/v2/services/{serviceId}/requests`)도 같은 방식:
 * `{METHOD} {URI(도메인 제외, 쿼리 포함)}\n{timestamp(ms)}\n{accessKey}` → HMAC-SHA256(secretKey) → Base64.
 * 본문은 서명 대상이 아니다. 비밀 키·서명 값은 로그에 남기지 않는다.
 */
export function ncpSignatureMessage(method: string, path: string, timestamp: string, accessKey: string): string {
  return `${method} ${path}\n${timestamp}\n${accessKey}`;
}

export function createNcpSignature({
  method,
  path,
  timestamp,
  accessKey,
  secretKey,
}: {
  method: string;
  path: string;
  timestamp: string;
  accessKey: string;
  secretKey: string;
}): string {
  return createHmac("sha256", secretKey).update(ncpSignatureMessage(method, path, timestamp, accessKey), "utf8").digest("base64");
}
