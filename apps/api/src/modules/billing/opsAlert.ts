/**
 * 운영 알림(DQ-7: 1차 채널은 Render 로그). `[billing-alert]` 접두사의 한 줄 JSON — 로그 알림 규칙이 이 접두사와 `"level":"critical"`로 잡는다.
 * 키·빌링키·authKey·토큰·전체 이메일은 넣지 않는다. 사용자·구독 id는 앞 4자만 남긴다(maskForLog).
 *
 * 결제 3-2 §5 알림 통합:
 * - `level`: critical(사람이 바로 봐야 함) | warn(확인 필요, 급하지 않음). 종류별 고정(ALERT_LEVELS).
 * - 억제(프로세스 메모리): **식별자가 모두 같은** 알림만 묶는다. 키 = `kind|orderId|subscriptionId|userId|otid|code|step`
 *   (step = `fields.step`, 없으면 detail의 첫 `:` 앞 — 작업·단계 이름). 식별자가 하나라도 다르면 다른 키라 **즉시 따로 나간다**
 *   (서로 다른 사용자·거래·작업의 알림을 합치지 않는다, 3-2 QA MEDIUM-1). 같은 키는 즉시 → 10분 → 1시간 → 6시간 → 24시간 간격으로만
 *   다시 내고, 그 사이 억제한 횟수는 다음 줄 또는 tick 끝 `flushBillingAlerts()` 요약 줄의 `repeat`로 붙는다(요약 줄은 그 키의 식별자를 그대로 싣는다).
 *   48시간 동안 없으면 처음부터 다시 센다.
 * - 집계: 소음이 큰 종류(job_failed·apple_api_error·webhook_signature_invalid·guardian_mail_failed)는 같은 키의 반복을 10분 창 단위로 한 줄에 모은다.
 * 시계는 주입한다(`setBillingAlertClock`, 테스트는 `resetBillingAlerts`).
 */
import { maskForLog } from "./maskers";

export type BillingAlertKind =
  | "renewal_missed"
  | "renewal_system_failure"
  | "renewal_billing_key_invalid"
  | "renewal_no_card"
  | "renewal_guardian_missing"
  | "renewal_overdue"
  | "duplicate_paid"
  | "duplicate_refund_failed"
  | "duplicate_refund_pending"
  | "refund_unresolved_expired"
  | "refund_replay_stuck"
  // 결제 3-3: 미확정 revoke_now가 갱신 뒤 반영돼 권한 조정을 none으로 낮춤(critical — 관리자가 현재 기간 처리를 정한다)
  | "refund_revoke_downgraded"
  | "paid_unapplied"
  | "period_mismatch"
  | "orphan_billing_key"
  | "job_failed"
  | "tick_gap"
  | "amount_mismatch"
  // 결제 3-2 웹훅·지문(§2)
  | "billing_key_deleted"
  | "webhook_signature_invalid"
  | "webhook_processing_failed"
  | "webhook_retry_exhausted"
  | "fingerprint_conflict"
  // 결제 3-2 일일 전체 대조(§3)
  | "toss_unknown_order"
  | "paid_without_toss"
  | "external_cancel_detected"
  | "refund_landed_late"
  | "cancel_amount_mismatch"
  | "refund_ledger_mismatch"
  | "daily_reconcile_mismatch"
  | "daily_reconcile_incomplete"
  | "daily_reconcile_report_failed"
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
  | "apple_config_invalid"
  // 보호자 동의 메일(NCP, Q19): 설정 오류(critical)·일시 실패(warn, 집계)·거부/인증 실패(critical)·동의 완료 메일 실패(critical)
  | "guardian_notifier_config_invalid"
  | "guardian_mail_failed"
  | "guardian_mail_rejected"
  | "guardian_receipt_failed"
  // 보호자 본인확인(포트원, 2026-12-24): 설정·인증 오류(critical) / 일시 실패(timeout·network·5xx·응답 모양, warn, 집계)
  | "guardian_identity_config_invalid"
  | "guardian_identity_provider_failed"
  // 선불 크레딧 C1(DC-6): 차감 RPC 실패로 차감 없이 허용함, 또는 확정 전에 예약이 반환돼 결과가 무료로 나감(critical)
  | "credit_charge_failed"
  // 선불 크레딧 C2: 닫힌(failed·expired) 충전 주문이 토스에서 승인돼 있어 지급함(warn) / 토스에서 직접 취소된 충전(우리 요청 없음, critical — 관리자 회수)
  // / 원장 정합성 불일치(critical) / 충전 환불 토스 거절·미확정 기한 초과(critical — 수동 처리)
  | "credit_paid_recovered"
  | "credit_external_cancel"
  | "credit_ledger_mismatch"
  | "credit_refund_failed"
  // 선불 크레딧 C2 수정(코드 리뷰 2026-12-20): 지급 전 주문이 토스에서 이미 취소됨(critical — 지급 안 함) / 토스 미확정 상태 24시간 초과로
  // 실패 처리(critical) / 주문 키 모드 ≠ 지금 키 모드라 조회·취소 생략(warn) / 충전 환불 결과를 확정할 수 없어 unknown 유지(critical)
  | "credit_canceled_before_grant"
  | "credit_order_stuck"
  | "credit_mode_mismatch"
  | "credit_refund_unclear"
  // 지급 전 일부 취소 결제의 남은 금액 자동 취소(2026-12-20 오너 결정): 완료(warn) / 끝나지 않은 토스 취소가 있어 미룸(warn) /
  // 거절·금액 변경·재전송 반복(critical)
  | "credit_auto_remainder_done"
  | "credit_auto_remainder_pending"
  | "credit_auto_remainder_failed"
  // Basic 즉시 중도해지(정책 2026-12 §9): 권한은 끝났는데 토스 취소가 거절됐거나 실행 중 오류(critical — 환불 수동 처리)
  | "user_refund_failed"
  // 정책 2026-12 P1b: 결제·보호자 동의의 consent_events 기록 실패(결제는 진행, subscription_consents·guardian_consents 증빙은 남음, warn)
  | "consent_record_failed";

export type BillingAlertLevel = "critical" | "warn";

/** 종류별 level. 여기 없는 종류는 critical이다. DEPLOYMENT "운영 알림 목록"과 같게 유지한다. */
export const WARN_ALERT_KINDS: ReadonlySet<BillingAlertKind> = new Set<BillingAlertKind>([
  "renewal_no_card",
  "renewal_guardian_missing",
  "duplicate_paid",
  "duplicate_refund_pending",
  "orphan_billing_key",
  "tick_gap",
  "billing_key_deleted",
  "webhook_signature_invalid",
  "external_cancel_detected",
  "refund_landed_late",
  "daily_reconcile_incomplete",
  "apple_unbound_notification",
  "apple_sandbox_not_allowed",
  "apple_price_increase",
  "apple_reconcile_drift",
  "guardian_mail_failed",
  "guardian_identity_provider_failed",
  "consent_record_failed",
  "credit_paid_recovered",
  "credit_mode_mismatch",
  "credit_auto_remainder_done",
  "credit_auto_remainder_pending",
]);

/** 종류 단위로 10분 집계하는 소음 큰 종류. */
export const AGGREGATED_ALERT_KINDS: ReadonlySet<BillingAlertKind> = new Set<BillingAlertKind>([
  "job_failed",
  "apple_api_error",
  "webhook_signature_invalid",
  "guardian_mail_failed",
  "guardian_identity_provider_failed",
]);

/** 같은 키 재알림 간격: 즉시, 10분, 1시간, 6시간, 24시간(이후 24시간마다). */
export const ALERT_BACKOFF_MS: readonly number[] = [0, 10 * 60_000, 60 * 60_000, 6 * 60 * 60_000, 24 * 60 * 60_000];
export const ALERT_AGGREGATE_WINDOW_MS = 10 * 60_000;
/** 마지막 발송 뒤 이만큼 조용하면 억제 상태를 지운다(다음 건은 즉시). */
export const ALERT_STATE_TTL_MS = 48 * 60 * 60_000;

export function alertLevel(kind: BillingAlertKind): BillingAlertLevel {
  return WARN_ALERT_KINDS.has(kind) ? "warn" : "critical";
}

export interface BillingAlertFields {
  orderId?: string | null;
  userId?: string | null;
  subscriptionId?: string | null;
  code?: string | null;
  detail?: string | null;
  /** Apple originalTransactionId. 앞 6자만 남긴다. */
  otid?: string | null;
  /** 작업·단계 식별자(억제 키에 쓴다). 없으면 detail의 첫 `:` 앞을 쓴다. */
  step?: string | null;
}

interface SuppressionState {
  lastEmitAt: number;
  step: number;
  suppressed: number;
  kind: BillingAlertKind;
  fields: BillingAlertFields;
}

export interface AlertSuppressor {
  /** 이번 건을 낼지와 붙일 repeat(그 사이 억제한 건수). */
  decide(kind: BillingAlertKind, fields: BillingAlertFields): { emit: boolean; repeat: number };
  /** 간격이 지난 억제분을 요약 줄로 돌려주고 비운다(tick 끝에 부른다). */
  flush(): { kind: BillingAlertKind; fields: BillingAlertFields; repeat: number }[];
  reset(): void;
}

/** 단계 식별자: fields.step, 없으면 detail의 첫 `:` 앞(최대 60자). */
export function alertStep(fields: BillingAlertFields): string {
  if (fields.step) return fields.step.slice(0, 60);
  if (!fields.detail) return "";
  const head = fields.detail.split(":")[0] ?? "";
  return head.slice(0, 60);
}

export function alertKey(kind: BillingAlertKind, fields: BillingAlertFields): string {
  return [kind, fields.orderId ?? "", fields.subscriptionId ?? "", fields.userId ?? "", fields.otid ?? "", fields.code ?? "", alertStep(fields)].join("|");
}

export function createAlertSuppressor(nowMs: () => number): AlertSuppressor {
  const states = new Map<string, SuppressionState>();

  function interval(kind: BillingAlertKind, step: number): number {
    if (AGGREGATED_ALERT_KINDS.has(kind)) return ALERT_AGGREGATE_WINDOW_MS;
    return ALERT_BACKOFF_MS[Math.min(step, ALERT_BACKOFF_MS.length - 1)] ?? 0;
  }

  return {
    decide(kind, fields) {
      const now = nowMs();
      const key = alertKey(kind, fields);
      const state = states.get(key);
      if (!state || now - state.lastEmitAt >= ALERT_STATE_TTL_MS || now < state.lastEmitAt) {
        states.set(key, { lastEmitAt: now, step: 1, suppressed: 0, kind, fields });
        return { emit: true, repeat: state && now - state.lastEmitAt >= ALERT_STATE_TTL_MS ? state.suppressed : 0 };
      }
      if (now - state.lastEmitAt >= interval(kind, state.step)) {
        const repeat = state.suppressed;
        states.set(key, { lastEmitAt: now, step: state.step + 1, suppressed: 0, kind, fields });
        return { emit: true, repeat };
      }
      state.suppressed += 1;
      return { emit: false, repeat: 0 };
    },
    flush() {
      const now = nowMs();
      const out: { kind: BillingAlertKind; fields: BillingAlertFields; repeat: number }[] = [];
      for (const [key, state] of states) {
        if (state.suppressed === 0) continue;
        if (now - state.lastEmitAt < interval(state.kind, state.step)) continue;
        out.push({ kind: state.kind, fields: state.fields, repeat: state.suppressed });
        states.set(key, { ...state, lastEmitAt: now, step: state.step + 1, suppressed: 0 });
      }
      return out;
    },
    reset() {
      states.clear();
    },
  };
}

let alertClock: () => number = () => Date.now();
const suppressor = createAlertSuppressor(() => alertClock());

/** 억제·집계 시계(서비스 묶음 조립 시 앱 시계로 맞춘다). */
export function setBillingAlertClock(nowMs: () => number): void {
  alertClock = nowMs;
}

/** 테스트 전용: 억제 상태와 시계를 처음으로 되돌린다. */
export function resetBillingAlerts(): void {
  suppressor.reset();
  alertClock = () => Date.now();
}

function write(kind: BillingAlertKind, fields: BillingAlertFields, repeat: number, summary: boolean): void {
  const payload: Record<string, string | number> = { kind, level: alertLevel(kind) };
  if (fields.orderId) payload["orderId"] = fields.orderId;
  if (fields.userId) payload["user"] = maskForLog(fields.userId);
  if (fields.subscriptionId) payload["subscription"] = maskForLog(fields.subscriptionId);
  if (fields.otid) payload["otid"] = maskForLog(fields.otid, 6);
  if (fields.code) payload["code"] = fields.code;
  if (fields.step) payload["step"] = fields.step.slice(0, 60);
  if (summary) payload["detail"] = `억제된 같은 알림 요약${alertStep(fields) ? ` (${alertStep(fields)})` : ""}`;
  else if (fields.detail) payload["detail"] = fields.detail.slice(0, 200);
  if (repeat > 0) payload["repeat"] = repeat;
  console.error(`[billing-alert] ${JSON.stringify(payload)}`);
}

export function billingAlert(kind: BillingAlertKind, fields: BillingAlertFields = {}): void {
  const decision = suppressor.decide(kind, fields);
  if (!decision.emit) return;
  write(kind, fields, decision.repeat, false);
}

/** 간격이 지난 억제·집계분을 요약 줄(`repeat`)로 낸다. tick 끝에 부른다. */
export function flushBillingAlerts(): number {
  const pending = suppressor.flush();
  for (const item of pending) write(item.kind, item.fields, item.repeat, true);
  return pending.length;
}
