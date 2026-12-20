import { parseEncryptionKey } from "./secretBox";

/**
 * 결제(구독 신청) 열림 판정(오너 결정 Q-O1). **기본 닫힘** — 아래가 모두 참일 때만 열린다.
 *
 * 1. env `BILLING_CHECKOUT_ENABLED === "true"`
 * 2. 토스 키 한 쌍(`TOSS_SECRET_KEY`·`TOSS_CLIENT_KEY`)이 API 개별 연동 키 형식이고 같은 환경(test/live)이다.
 *    live 키는 `TOSS_LIVE_KEYS_ALLOWED === "true"`일 때만 허용한다(아니면 닫힘 — 서버는 정상 기동).
 * 3. `BILLING_ENCRYPTION_KEY`가 base64 32바이트다.
 * 4. `BILLING_WEB_ORIGIN`이 origin 형식이다(운영은 https만).
 * 5. DB `billing_settings.checkout_opens_at`이 not null이고 now ≥ 그 값,
 *    `paid_terms_version`·`refund_policy_version`·`refund_notice`가 비어 있지 않다(Q-O13).
 *    2단계 컬럼이 없거나(SQL 미적용) 조회에 실패하면 닫힘.
 *
 * env 쪽(1~4)이 닫혀 있으면 DB를 읽지 않는다. 닫힘 이유는 로그용 코드만 남기고 키 값은 절대 남기지 않는다.
 */

export type CheckoutClosedReason =
  | "switch_off"
  | "toss_keys_missing"
  | "toss_keys_invalid"
  | "toss_live_keys_not_allowed"
  | "encryption_key_invalid"
  | "web_origin_invalid"
  | "settings_unavailable"
  | "opens_at_missing"
  | "not_open_yet"
  | "terms_missing";

export interface CheckoutEnvInput {
  enabled: boolean;
  secretKey: string;
  clientKey: string;
  liveKeysAllowed: boolean;
  encryptionKey: string;
  webOrigin: string;
  nodeEnv: string;
}

export interface CheckoutRuntimeConfig {
  mode: "test" | "live";
  secretKey: string;
  clientKey: string;
  encryptionKey: Buffer;
  webOrigin: string;
}

export type CheckoutConfigResult = { ok: true; config: CheckoutRuntimeConfig } | { ok: false; reason: CheckoutClosedReason };

/** `billing_settings`의 2단계 컬럼(getCheckoutSettings). */
export interface CheckoutSettings {
  checkoutOpensAt: Date | null;
  paidTermsVersion: string | null;
  refundPolicyVersion: string | null;
  refundNotice: string | null;
  refundPolicyUrl: string | null;
}

export interface OpenCheckoutSettings {
  checkoutOpensAt: Date;
  paidTermsVersion: string;
  refundPolicyVersion: string;
  refundNotice: string;
  refundPolicyUrl: string | null;
}

/** API 개별 연동 키만(https://docs.tosspayments.com/reference/using-api/api-keys). 결제위젯 키(gck/gsk)는 빌링에 쓰지 않는다. */
const SECRET_KEY_PATTERN = /^(test|live)_sk_[A-Za-z0-9]+$/;
const CLIENT_KEY_PATTERN = /^(test|live)_ck_[A-Za-z0-9]+$/;

export function parseWebOrigin(raw: string, nodeEnv: string): string | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  // origin만(경로·쿼리·끝 슬래시 없음). successUrl 등은 서버가 이 값 뒤에 고정 경로를 붙인다.
  if (url.origin !== trimmed) return null;
  if (url.protocol === "https:") return url.origin;
  if (url.protocol === "http:" && nodeEnv !== "production") return url.origin;
  return null;
}

export function evaluateCheckoutConfig(input: CheckoutEnvInput): CheckoutConfigResult {
  if (!input.enabled) return { ok: false, reason: "switch_off" };
  const secretKey = input.secretKey.trim();
  const clientKey = input.clientKey.trim();
  if (secretKey === "" || clientKey === "") return { ok: false, reason: "toss_keys_missing" };
  const secretMatch = SECRET_KEY_PATTERN.exec(secretKey);
  const clientMatch = CLIENT_KEY_PATTERN.exec(clientKey);
  if (!secretMatch || !clientMatch || secretMatch[1] !== clientMatch[1]) return { ok: false, reason: "toss_keys_invalid" };
  const mode = secretMatch[1] === "live" ? "live" : "test";
  if (mode === "live" && !input.liveKeysAllowed) return { ok: false, reason: "toss_live_keys_not_allowed" };
  const encryptionKey = parseEncryptionKey(input.encryptionKey);
  if (!encryptionKey) return { ok: false, reason: "encryption_key_invalid" };
  const webOrigin = parseWebOrigin(input.webOrigin, input.nodeEnv);
  if (!webOrigin) return { ok: false, reason: "web_origin_invalid" };
  return { ok: true, config: { mode, secretKey, clientKey, encryptionKey, webOrigin } };
}

function nonEmpty(value: string | null): string | null {
  return value !== null && value.trim() !== "" ? value : null;
}

export function evaluateCheckoutSettings(
  now: Date,
  settings: CheckoutSettings | null,
): { ok: true; settings: OpenCheckoutSettings } | { ok: false; reason: CheckoutClosedReason } {
  if (!settings) return { ok: false, reason: "settings_unavailable" };
  if (!settings.checkoutOpensAt) return { ok: false, reason: "opens_at_missing" };
  if (now.getTime() < settings.checkoutOpensAt.getTime()) return { ok: false, reason: "not_open_yet" };
  const paidTermsVersion = nonEmpty(settings.paidTermsVersion);
  const refundPolicyVersion = nonEmpty(settings.refundPolicyVersion);
  const refundNotice = nonEmpty(settings.refundNotice);
  if (!paidTermsVersion || !refundPolicyVersion || !refundNotice) return { ok: false, reason: "terms_missing" };
  return {
    ok: true,
    settings: {
      checkoutOpensAt: settings.checkoutOpensAt,
      paidTermsVersion,
      refundPolicyVersion,
      refundNotice,
      refundPolicyUrl: nonEmpty(settings.refundPolicyUrl),
    },
  };
}

export type CheckoutGate =
  | { open: true; config: CheckoutRuntimeConfig; settings: OpenCheckoutSettings }
  | { open: false; reason: CheckoutClosedReason };

export interface CheckoutAvailability {
  check(): Promise<CheckoutGate>;
}

export interface CheckoutAvailabilityDeps {
  config: CheckoutConfigResult;
  /** 2단계 설정 조회. 컬럼 없음·실패는 null(= 닫힘)로 돌려준다. */
  loadSettings: () => Promise<CheckoutSettings | null>;
  clock: () => Date;
}

export function createCheckoutAvailability({ config, loadSettings, clock }: CheckoutAvailabilityDeps): CheckoutAvailability {
  return {
    async check() {
      if (!config.ok) return { open: false, reason: config.reason };
      let settings: CheckoutSettings | null;
      try {
        settings = await loadSettings();
      } catch (error) {
        console.error("[checkoutAvailability] 결제 설정 조회 실패 — 닫힘으로 봅니다", error instanceof Error ? error.message : "unknown");
        settings = null;
      }
      const evaluated = evaluateCheckoutSettings(clock(), settings);
      if (!evaluated.ok) return { open: false, reason: evaluated.reason };
      return { open: true, config: config.config, settings: evaluated.settings };
    },
  };
}
