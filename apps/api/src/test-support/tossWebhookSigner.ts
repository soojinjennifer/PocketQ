/**
 * 테스트 전용 토스 웹훅 서명기(빌드 제외 폴더 — tsconfig.build가 test-support를 뺀다). 실제 토스 키를 쓰지 않는다.
 * 토스 문서 규칙대로 `HMAC_SHA256(key, rawBody + ":" + transmissionTime)`을 base64로 `v1:` 접두사에 붙인다.
 */
import { createHmac } from "node:crypto";

export interface SignOptions {
  /** transmission-time 헤더 값(기본: 지금 epoch 초). */
  time?: string;
  /** 키 해석: utf8(문자열 바이트, 기본) 또는 hex. */
  variant?: "utf8" | "hex";
  /** 앞에 붙일 다른(틀린) 서명들 — 여러 v1 값 중 하나만 맞아도 통과하는지 확인용. */
  decoys?: string[];
}

export function signTossWebhook(rawBody: string | Buffer, secret: string, options: SignOptions = {}): { signature: string; time: string } {
  const time = options.time ?? String(Math.floor(Date.now() / 1000));
  const key = options.variant === "hex" ? Buffer.from(secret, "hex") : Buffer.from(secret, "utf8");
  const body = typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : rawBody;
  const mac = createHmac("sha256", key).update(body).update(`:${time}`, "utf8").digest("base64");
  const parts = [...(options.decoys ?? []).map((d) => `v1:${d}`), `v1:${mac}`];
  return { signature: parts.join(","), time };
}
