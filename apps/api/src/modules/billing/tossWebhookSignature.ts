import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * 토스 웹훅 서명 검증(결제 3-2 §2, 순수 함수). 토스 문서(WHE):
 * 1. `{WEBHOOK_PAYLOAD}:{tosspayments-webhook-transmission-time}`을 보안 키로 HMAC SHA-256 한다.
 * 2. `tosspayments-webhook-signature` 헤더의 `v1:` 값들(콤마 구분)을 base64 디코딩한다.
 * 3. 하나라도 같으면 유효하다. transmission-time이 수신 시각과 5분 넘게 차이 나면 처리하지 않는다.
 *
 * [확인 불가] 보안 키를 문자열 바이트(utf8)로 쓰는지 hex를 바이트로 바꿔 쓰는지 문서에 없다 → 둘 다 시도하고 맞은 쪽(`variant`)을 돌려준다.
 * `keyFormat`을 주면(`TOSS_WEBHOOK_KEY_FORMAT`) 그 방식만 쓴다. 원문·서명·키는 결과·오류에 싣지 않는다.
 */

export const WEBHOOK_MAX_SKEW_MS = 5 * 60 * 1000;
export type WebhookKeyVariant = "utf8" | "hex";

export type WebhookSignatureResult =
  | { ok: true; variant: WebhookKeyVariant; transmittedAt: Date }
  | { ok: false; reason: "missing_signature" | "missing_time" | "invalid_time" | "time_skew" | "mismatch" };

export interface VerifyWebhookSignatureInput {
  rawBody: Buffer;
  signatureHeader: string | undefined;
  transmissionTime: string | undefined;
  secret: string;
  keyFormat?: WebhookKeyVariant | undefined;
  nowMs: number;
  maxSkewMs?: number;
}

/**
 * transmission-time 해석(토스 문서는 형식을 명시하지 않는다 — 세 형식을 모두 받는다). 서버 타임존(TZ)과 무관하다:
 * - 숫자(소수점 허용)만이면 epoch: 10^11 미만은 초(소수점 초 허용), 그 이상은 밀리초
 * - ISO 8601: 오프셋(`Z`·`±hh:mm`·`±hhmm`)이 있으면 그대로, **없으면 KST(+09:00)로 해석**한다(토스 createdAt 규칙과 같다, 3-2 QA MEDIUM-2)
 * 해석하지 못하면 null.
 */
export function parseTransmissionTime(value: string | undefined): Date | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (/^\d{1,16}(\.\d{1,9})?$/.test(trimmed)) {
    const n = Number(trimmed);
    if (!Number.isFinite(n)) return null;
    const ms = n < 1e11 ? Math.round(n * 1000) : Math.round(n);
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?$/i.test(trimmed)) return null;
  const upper = trimmed.toUpperCase().replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  const withOffset = /(Z|[+-]\d{2}:\d{2})$/.test(upper) ? upper : `${upper}+09:00`;
  const ms = Date.parse(withOffset);
  return Number.isNaN(ms) ? null : new Date(ms);
}

/** 서명 헤더에서 `v1:` 값들을 base64 디코딩한다(형식이 틀린 조각은 버린다). */
export function parseSignatureHeader(header: string): Buffer[] {
  const out: Buffer[] = [];
  for (const part of header.split(",")) {
    const piece = part.trim();
    if (!piece.startsWith("v1:")) continue;
    const encoded = piece.slice(3).trim();
    if (encoded === "" || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(encoded)) continue;
    const decoded = Buffer.from(encoded.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    if (decoded.length > 0) out.push(decoded);
  }
  return out;
}

function keyBytes(secret: string, variant: WebhookKeyVariant): Buffer | null {
  if (variant === "utf8") return Buffer.from(secret, "utf8");
  if (secret.length === 0 || secret.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(secret)) return null;
  return Buffer.from(secret, "hex");
}

export function computeWebhookSignature(key: Buffer, rawBody: Buffer, transmissionTime: string): Buffer {
  return createHmac("sha256", key).update(rawBody).update(":", "utf8").update(transmissionTime, "utf8").digest();
}

export function verifyTossWebhookSignature(input: VerifyWebhookSignatureInput): WebhookSignatureResult {
  const { rawBody, signatureHeader, transmissionTime, secret, keyFormat, nowMs } = input;
  const maxSkewMs = input.maxSkewMs ?? WEBHOOK_MAX_SKEW_MS;
  if (!signatureHeader || signatureHeader.trim() === "") return { ok: false, reason: "missing_signature" };
  if (transmissionTime === undefined || transmissionTime.trim() === "") return { ok: false, reason: "missing_time" };
  const transmittedAt = parseTransmissionTime(transmissionTime);
  if (!transmittedAt) return { ok: false, reason: "invalid_time" };
  if (Math.abs(nowMs - transmittedAt.getTime()) > maxSkewMs) return { ok: false, reason: "time_skew" };
  const candidates = parseSignatureHeader(signatureHeader);
  if (candidates.length === 0) return { ok: false, reason: "missing_signature" };
  const variants: WebhookKeyVariant[] = keyFormat ? [keyFormat] : ["utf8", "hex"];
  for (const variant of variants) {
    const key = keyBytes(secret, variant);
    if (!key) continue;
    // 헤더 값 그대로(트림 안 함) 서명에 쓴다 — 토스가 보낸 문자열 그대로가 서명 대상이다.
    const expected = computeWebhookSignature(key, rawBody, transmissionTime);
    for (const candidate of candidates) {
      if (candidate.length === expected.length && timingSafeEqual(candidate, expected)) return { ok: true, variant, transmittedAt };
    }
  }
  return { ok: false, reason: "mismatch" };
}
