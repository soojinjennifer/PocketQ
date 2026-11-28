/**
 * 운영 알림(DQ-7: 1차 채널은 Render 로그). `[billing-alert]` 접두사의 한 줄 JSON — 로그 알림 규칙이 이 접두사로 잡는다.
 * 키·빌링키·authKey·토큰·전체 이메일은 넣지 않는다. 사용자·구독 id는 앞 4자만 남긴다(maskForLog).
 */
import { maskForLog } from "./maskers";

export type BillingAlertKind =
  | "renewal_missed"
  | "renewal_system_failure"
  | "renewal_no_card"
  | "renewal_guardian_missing"
  | "duplicate_paid"
  | "duplicate_refund_failed"
  | "duplicate_refund_pending"
  | "refund_unresolved_released"
  | "paid_unapplied"
  | "period_mismatch"
  | "orphan_billing_key"
  | "job_failed"
  | "amount_mismatch"
  // 결제 3A Apple(계획 §5.4)
  | "apple_other_provider_conflict"
  | "apple_other_apple_subscription"
  | "apple_owned_by_other_user"
  | "apple_unbound_notification"
  | "apple_sandbox_not_allowed"
  | "apple_minor_without_guardian"
  | "apple_renewed_after_guardian_revoke"
  | "apple_price_increase"
  | "apple_revoke"
  | "apple_unknown_product"
  | "apple_state_mismatch"
  | "apple_notification_failed"
  | "apple_reconcile_drift"
  | "apple_api_error"
  | "apple_config_invalid";

export interface BillingAlertFields {
  orderId?: string | null;
  userId?: string | null;
  subscriptionId?: string | null;
  code?: string | null;
  detail?: string | null;
  /** Apple originalTransactionId. 앞 6자만 남긴다. */
  otid?: string | null;
}

export function billingAlert(kind: BillingAlertKind, fields: BillingAlertFields = {}): void {
  const payload: Record<string, string> = { kind };
  if (fields.orderId) payload["orderId"] = fields.orderId;
  if (fields.userId) payload["user"] = maskForLog(fields.userId);
  if (fields.subscriptionId) payload["subscription"] = maskForLog(fields.subscriptionId);
  if (fields.otid) payload["otid"] = maskForLog(fields.otid, 6);
  if (fields.code) payload["code"] = fields.code;
  if (fields.detail) payload["detail"] = fields.detail.slice(0, 200);
  console.error(`[billing-alert] ${JSON.stringify(payload)}`);
}
