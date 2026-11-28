/**
 * 자동결제(갱신) 실패 분류(결제 3-2 T3-b, 계획 §1 표 [추정]). 모두 past_due로 두고(자동 재시도 없음, DQ-8) 알림만 다르다.
 * - card: 카드·잔액 문제(사용자가 카드를 바꾸거나 잔액을 채워야 한다) → 알림 없음
 * - billing_key: 빌링키가 무효(토스에서 삭제·고객키 불일치) → `renewal_billing_key_invalid`(critical)
 * - system: 우리 키·요청·금액 오류, 응답 유실 뒤 결제 없음(NOT_FOUND_PAYMENT), 그 밖의 미분류 → `renewal_system_failure`(critical)
 */
export type ChargeFailureClass = "card" | "billing_key" | "system";

export const CARD_FAILURE_CODES: ReadonlySet<string> = new Set([
  "REJECT_CARD_PAYMENT",
  "REJECT_ACCOUNT_PAYMENT",
  "REJECT_CARD_COMPANY",
  "INVALID_REJECT_CARD",
  "INVALID_STOPPED_CARD",
  "INVALID_CARD_LOST_OR_STOLEN",
  "INVALID_CARD_EXPIRATION",
  "INVALID_CARD_NUMBER",
  "EXCEED_MAX_AUTH_COUNT",
  "KYC_BLOCKED",
]);

export const BILLING_KEY_FAILURE_CODES: ReadonlySet<string> = new Set(["INVALID_BILL_KEY_REQUEST", "NOT_FOUND_BILLING", "NOT_MATCHES_CUSTOMER_KEY"]);

export function classifyChargeFailure(code: string): ChargeFailureClass {
  if (CARD_FAILURE_CODES.has(code)) return "card";
  if (BILLING_KEY_FAILURE_CODES.has(code)) return "billing_key";
  return "system";
}
