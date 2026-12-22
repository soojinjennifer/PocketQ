import { env } from "../../../config/env";
import { parseWebOrigin } from "../checkoutAvailability";

/**
 * 선불 충전(토스 일반결제) env 판정(C2, L1 §6B.6 "결제 열림 조건" 4번, `toss_billing_and_payment_plan.md` §3-1).
 *
 * - 키는 `TOSS_PAYMENT_SECRET_KEY`·`TOSS_PAYMENT_CLIENT_KEY`만 쓴다. 빌링 키(`TOSS_SECRET_KEY`·`TOSS_CLIENT_KEY`)로 대신하지 않는다
 *   (두 MID가 같은지는 토스 확인 필요 — Q39. 같다면 오너가 같은 값을 두 env에 넣는다).
 * - API 개별 연동 키 형식(`test_sk_`/`live_sk_`, `test_ck_`/`live_ck_`)만 받는다. 결제위젯 키(`gsk`/`gck`)는 거부한다.
 * - 두 키의 test/live 모드가 같아야 하고, 빌링 키가 설정돼 있으면 그 모드와도 같아야 한다. live는 `TOSS_LIVE_KEYS_ALLOWED`일 때만.
 * - successUrl·failUrl을 만들 `BILLING_WEB_ORIGIN`이 origin 형식이어야 한다(운영은 https만).
 * 닫힘 이유는 코드만 남기고 키 값은 남기지 않는다.
 */

export type CreditPaymentClosedReason =
  | "payment_keys_missing"
  | "payment_keys_invalid"
  | "payment_mode_mismatch"
  | "live_keys_not_allowed"
  | "web_origin_invalid";

export interface CreditPaymentEnvInput {
  secretKey: string;
  clientKey: string;
  /** 빌링 시크릿 키(모드 비교에만 쓴다). */
  billingSecretKey: string;
  liveKeysAllowed: boolean;
  webOrigin: string;
  nodeEnv: string;
}

export interface CreditPaymentConfig {
  mode: "test" | "live";
  secretKey: string;
  clientKey: string;
  webOrigin: string;
}

export type CreditPaymentConfigResult = { ok: true; config: CreditPaymentConfig } | { ok: false; reason: CreditPaymentClosedReason };

const SECRET_KEY_PATTERN = /^(test|live)_sk_[A-Za-z0-9]+$/;
const CLIENT_KEY_PATTERN = /^(test|live)_ck_[A-Za-z0-9]+$/;

export const CREDIT_PAYMENT_CLOSED: CreditPaymentConfigResult = { ok: false, reason: "payment_keys_missing" };

export function evaluateCreditPaymentConfig(input: CreditPaymentEnvInput): CreditPaymentConfigResult {
  const secretKey = input.secretKey.trim();
  const clientKey = input.clientKey.trim();
  if (secretKey === "" || clientKey === "") return { ok: false, reason: "payment_keys_missing" };
  const secretMatch = SECRET_KEY_PATTERN.exec(secretKey);
  const clientMatch = CLIENT_KEY_PATTERN.exec(clientKey);
  if (!secretMatch || !clientMatch) return { ok: false, reason: "payment_keys_invalid" };
  if (secretMatch[1] !== clientMatch[1]) return { ok: false, reason: "payment_mode_mismatch" };
  const mode = secretMatch[1] === "live" ? "live" : "test";
  const billingMatch = SECRET_KEY_PATTERN.exec(input.billingSecretKey.trim());
  if (billingMatch && billingMatch[1] !== secretMatch[1]) return { ok: false, reason: "payment_mode_mismatch" };
  if (mode === "live" && !input.liveKeysAllowed) return { ok: false, reason: "live_keys_not_allowed" };
  const webOrigin = parseWebOrigin(input.webOrigin, input.nodeEnv);
  if (!webOrigin) return { ok: false, reason: "web_origin_invalid" };
  return { ok: true, config: { mode, secretKey, clientKey, webOrigin } };
}

/** 운영 env로 판정한 충전 일반결제 설정. 키가 없으면 닫힘. */
export function creditPaymentConfigFromEnv(): CreditPaymentConfigResult {
  return evaluateCreditPaymentConfig({
    secretKey: env.tossPaymentSecretKey,
    clientKey: env.tossPaymentClientKey,
    billingSecretKey: env.tossSecretKey,
    liveKeysAllowed: env.tossLiveKeysAllowed,
    webOrigin: env.billingWebOrigin,
    nodeEnv: env.nodeEnv,
  });
}

/**
 * 토스 가맹 심사 계정(`CREDITS_REVIEW_USER_IDS`) 중 지금 쓰이는 목록. 충전 일반결제 키가 테스트 키일 때만 돌려주고, 라이브 키·키 없음이면 빈 목록이다.
 * 무료 운영 중 심사 계정의 크레딧 차감(판정)과 재열람 계보(차감)가 같은 목록을 쓴다.
 */
export function activeCreditReviewUserIds(): readonly string[] {
  const config = creditPaymentConfigFromEnv();
  return config.ok && config.config.mode === "test" ? env.creditsReviewUserIds : [];
}
