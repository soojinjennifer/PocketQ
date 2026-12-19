import type { SupabaseClient } from "@supabase/supabase-js";
import type { BillingProvider, SubscriptionStatus } from "shared-types";
import { getSupabaseServerClient } from "../supabase/client";
import {
  insertBillingMethodRow,
  mapOrderRow,
  mapSessionRow,
  ORDER_STATUSES,
  type BillingMethodRecord,
  type CheckoutSessionRecord,
  type NewBillingMethod,
  type PaymentOrderRecord,
  type PaymentOrderStatus,
} from "./billingCheckoutRepository";
import { isMissingSchemaError } from "./billingRepository";

/**
 * 결제 Phase 3 운영 저장소(갱신·대사·만료·해지·카드 변경·결제내역·환불). 1단계 `billingRepository`·2단계 `billingCheckoutRepository`의
 * 기존 select 문자열은 바꾸지 않는다(2단계 F2). 3단계 설정은 `getOpsSettings`로 따로 읽고, 컬럼이 없거나 실패하면 null(= 닫힘)이다.
 * 여러 행을 함께 바꾸는 전이는 모두 RPC(service_role만)다. 토스 호출은 이 저장소 밖에서 한다.
 */

/** user_refund: 사용자 즉시 중도해지·환불(정책 2026-12, 마이그레이션 20270203000000). 상태는 refunded. */
export type CancelSource = "user" | "guardian_revoked" | "card_deleted" | "admin" | "app_store" | "user_refund";

export interface OpsSettings {
  renewalsEnabled: boolean;
  renewalDryRun: boolean;
}

export interface ManagedSubscription {
  id: string;
  /** 회원 id. 탈퇴하면(FK set null) null. */
  userId: string | null;
  planId: string;
  provider: BillingProvider;
  status: SubscriptionStatus;
  billingMethodId: string | null;
  billingAnchorDay: number | null;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  nextBillingAt: Date | null;
  cancelRequestedAt: Date | null;
  cancelSource: CancelSource | null;
  lastRenewalFailedAt: Date | null;
  createdAt: Date;
  /** 3A(A7): Apple 자동 갱신 켬/끔(App Store renewalInfo). 토스는 null. */
  appleAutoRenew: boolean | null;
  appleEnvironment: "Production" | "Sandbox" | null;
}

export interface OrderDetail extends PaymentOrderRecord {
  paymentKey: string | null;
  receiptUrl: string | null;
  approvedAmount: number | null;
  canceledAmount: number;
  paidAt: Date | null;
  attention: string | null;
}

export interface ClaimRenewalInput {
  subscriptionId: string;
  now: Date;
  orderId: string;
  amount: number;
  orderName: string;
  periodEnd: Date;
}

export type ClaimRenewalOutcome = "claimed" | "existing" | "busy" | "not_due" | "canceled" | "no_card" | "guardian_missing" | "not_found";

export interface ClaimRenewalResult {
  outcome: ClaimRenewalOutcome;
  orderUuid: string | null;
}

export interface ApplyPaidInput {
  orderUuid: string;
  paymentKey: string | null;
  approvedAt: Date;
  /** 첫 결제 규칙일 때 쓰는 기간 끝·기준일(승인 시각 기준). 갱신 규칙은 주문의 period_end를 쓴다. */
  periodEnd: Date;
  anchorDay: number;
  receiptUrl: string | null;
  amount: number | null;
  attemptId: string | null;
  rawResponse: unknown;
}

export interface ApplyPaidResult {
  applied: boolean;
  orderStatus: PaymentOrderStatus | null;
  duplicate: boolean;
  subscriptionExtended: boolean;
  subscriptionStatus: SubscriptionStatus | null;
}

export interface MarkRenewalFailedInput {
  orderUuid: string;
  attemptId: string | null;
  errorCode: string;
  errorMessage: string;
  rawResponse: unknown;
}

export type CancelRpcOutcome = "scheduled" | "already" | "not_found" | "managed_by_app_store" | "not_cancellable";
export interface CancelRpcResult {
  outcome: CancelRpcOutcome;
  currentPeriodEnd: Date | null;
}

/** not_undoable: 관리자 해지 예약(cancel_source admin)은 사용자가 되돌릴 수 없다(3-3 D4, 마이그레이션 3-3). */
export type UndoRpcOutcome = "restored" | "not_found" | "managed_by_app_store" | "cancel_not_scheduled" | "period_ended" | "guardian_missing" | "not_undoable";
export interface UndoRpcResult {
  outcome: UndoRpcOutcome;
  subscriptionId: string | null;
  status: "active" | "past_due" | null;
  currentPeriodEnd: Date | null;
  nextBillingAt: Date | null;
  dueNow: boolean;
}

export interface ExpiredRow {
  subscriptionId: string;
  userId: string | null;
  previousStatus: SubscriptionStatus;
}

export type ReplaceCardOutcome = "replaced" | "already" | "invalid_session" | "subscription_closed" | "invalid_method";

export type RefundEntitlementAction = "revoke_now" | "keep_until_period_end" | "none";
export type RefundStatus = "requested" | "done" | "failed" | "unknown";

export interface RequestRefundInput {
  orderUuid: string;
  /** null이면 남은 전액. */
  amount: number | null;
  reason: string;
  requestedBy: string;
  action: RefundEntitlementAction;
  idempotencyKey: string;
}

/** past_period: revoke_now인데 주문이 구독의 현재 기간 주문이 아니다(3-3 D5, 마이그레이션 3-3 이후 RPC도 돌려준다). */
export type RequestRefundOutcome = "created" | "existing" | "exceeds" | "in_progress" | "not_refundable" | "not_found" | "past_period";
export interface RequestRefundResult {
  outcome: RequestRefundOutcome;
  refundId: string | null;
  status: RefundStatus | null;
  amount: number | null;
  orderUuid: string | null;
  /** 환불 요청 행 생성 시각(미확정 환불 해제 기준). */
  createdAt: Date | null;
}

/** 미확정(requested·unknown) 환불 행(대사용). */
export interface OpenRefund {
  id: string;
  orderUuid: string;
  amount: number;
  reason: string;
  idempotencyKey: string;
  status: "requested" | "unknown";
  requestedBy: string;
  createdAt: Date;
  /** 3-2 §1.1 재전송 상태. 3-2 SQL 적용 전이면 0·null. */
  resendCount: number;
  nextCheckAt: Date | null;
  lastTossCode: string | null;
  sameErrorCount: number;
}

export interface ApplyRefundInput {
  refundId: string;
  status: "done" | "failed" | "unknown";
  transactionKey: string | null;
  errorCode: string | null;
  rawResponse: unknown;
}

export interface ApplyRefundResult {
  applied: boolean;
  status: RefundStatus | null;
  orderStatus: PaymentOrderStatus | null;
  canceledAmount: number;
  subscriptionStatus: SubscriptionStatus | null;
  /**
   * 3-3 D5(적용 단계): revoke_now 환불이 done으로 반영될 때 주문이 이미 지난 기간이 돼 있어(예: 미확정 중 갱신 결제 성공)
   * 구독을 refunded로 바꾸지 않고 none으로 낮췄다. 마이그레이션 3-3 이전 RPC는 이 값을 주지 않는다(false).
   */
  entitlementDowngraded: boolean;
}

/** 같은 멱등 키로 이미 만든 환불(관리자 사전 검사가 RPC와 같은 판정 순서를 쓰기 위해, 3-3). */
export interface RefundKeyRecord {
  orderUuid: string;
  status: RefundStatus;
}

/** 일일 대조용 주문(마지막 개별 조회 시각 포함, 3-2 컬럼). */
export interface ReconcileOrder extends OrderDetail {
  lastFullCheckAt: Date | null;
}

export interface OrderCursor {
  createdAt: Date;
  id: string;
}

/** billing_job_leases의 마지막 결과(일 1회 게이트·tick_gap·미리보기). */
export interface LeaseInfo {
  lastFinishedAt: Date | null;
  lastStartedAt: Date | null;
  lastResult: Record<string, unknown> | null;
}

// ── 결제 3-2(20270105000000_billing_phase3_2.sql) ───────────────────────────
export type TossWebhookStatus = "received" | "processed" | "ignored" | "failed";

export interface TossWebhookRecordInput {
  dedupeKey: string;
  eventId: string | null;
  eventType: string | null;
  eventCreatedAt: Date | null;
  /** BILLING_DELETED의 빌링키 지문. 빌링키 원문은 저장하지 않는다. */
  fingerprint: string | null;
  /** 허용 목록 필드만. */
  payload: Record<string, unknown>;
  retriedCount: number | null;
}

export interface TossWebhookRecordResult {
  inserted: boolean;
  id: string;
  status: TossWebhookStatus;
}

export interface FinishTossWebhookInput {
  id: string;
  status: "processed" | "ignored" | "failed";
  outcome: string | null;
  error: string | null;
  nextAttemptAt: Date | null;
}

export interface PendingTossWebhook {
  id: string;
  eventType: string | null;
  fingerprint: string | null;
  attempts: number;
  status: TossWebhookStatus;
}

export type MarkMethodDeletedOutcome = "deleted" | "already" | "not_found" | "pending_backfill";
export interface MarkMethodDeletedResult {
  outcome: MarkMethodDeletedOutcome;
  methodId: string | null;
  userId: string | null;
  inUse: boolean;
  subscriptionId: string | null;
  subscriptionStatus: SubscriptionStatus | null;
  previousStatus: "active" | "replaced" | "deleted" | null;
}

export interface MethodWithoutFingerprint {
  id: string;
  userId: string | null;
  billingKeyEncrypted: string;
}

export type SetFingerprintOutcome = "set" | "already" | "not_found" | "conflict";

export interface NoteRefundResendInput {
  refundId: string;
  /** 토스 오류 코드. 타임아웃·네트워크면 null. */
  code: string | null;
  httpStatus: number | null;
  nextCheckAt: Date;
}

export interface ExternalCancel {
  transactionKey: string;
  amount: number;
  canceledAt: string | null;
}

export interface ExternalCancelResult {
  applied: boolean;
  reason: "not_found" | "not_paid" | "in_progress" | "no_gap" | null;
  externalCreated: number;
  lateMatched: number;
  lateMatchedRefundIds: string[];
  orderStatus: PaymentOrderStatus | null;
  canceledAmount: number;
}

export interface ReconcileReportInput {
  runDate: string;
  windowStart: Date;
  windowEnd: Date;
  tossTransactions: number;
  ordersCompared: number;
  mismatches: number;
  autoFixed: number;
  partial: boolean;
  details: Record<string, unknown>[];
}

export interface ReconcileReportRow {
  runDate: string;
  windowStart: Date | null;
  windowEnd: Date | null;
  tossTransactions: number;
  ordersCompared: number;
  mismatches: number;
  autoFixed: number;
  partial: boolean;
  runs: number;
  details: unknown[];
  updatedAt: Date | null;
}

export interface RefundLedgerRow {
  orderUuid: string;
  amount: number;
  status: RefundStatus;
}

export type RenewalPrediction = "ok" | "no_card" | "guardian_missing" | "inflight" | "already_ordered";
export interface RenewalPreviewRow {
  subscriptionId: string;
  /** 탈퇴 회원은 null. */
  userId: string | null;
  nextBillingAt: Date | null;
  attemptAt: Date | null;
  currentPeriodEnd: Date | null;
  planId: string;
  amount: number | null;
  predicted: RenewalPrediction;
}

export interface OverdueAlertRow {
  subscriptionId: string;
  userId: string | null;
  billingDate: string | null;
  orderStatus: PaymentOrderStatus | null;
}

export interface BillingOpsRepository {
  /** 3단계 설정(renewals_enabled·renewal_dry_run). 컬럼·테이블이 없거나 실패하면 null(= 갱신 닫힘). 60초 캐시. */
  getOpsSettings(): Promise<OpsSettings | null>;
  tryAcquireLease(name: string, holder: string, ttlSeconds: number): Promise<boolean>;
  releaseLease(name: string, holder: string, result: Record<string, unknown>): Promise<void>;
  /** 진행 중 구독이 있으면 그것, 없으면 가장 최근 구독(관리 화면). */
  getLatestSubscription(userId: string): Promise<ManagedSubscription | null>;
  getSubscription(id: string): Promise<ManagedSubscription | null>;
  /** 토스 active 중 next_billing_at + 3시간 <= now < current_period_end(계획 §3.1). */
  listDueRenewals(now: Date, limit: number): Promise<ManagedSubscription[]>;
  claimRenewal(input: ClaimRenewalInput): Promise<ClaimRenewalResult>;
  /** RPC billing_recover_paid_order — 승인된 주문을 kind별 규칙으로 반영(pending·unknown·failed). */
  applyPaidOrder(input: ApplyPaidInput): Promise<ApplyPaidResult>;
  markRenewalFailed(input: MarkRenewalFailedInput): Promise<{ applied: boolean; orderStatus: PaymentOrderStatus | null; pastDue: boolean }>;
  /** 2단계 RPC가 남기지 않는 승인 정보(paymentKey·영수증·승인 금액)를 주문에 기록한다. */
  recordPaymentDetails(orderUuid: string, details: { paymentKey: string | null; receiptUrl: string | null; approvedAmount: number | null }): Promise<void>;
  cancelSubscription(userId: string, now: Date): Promise<CancelRpcResult>;
  undoCancel(userId: string, now: Date): Promise<UndoRpcResult>;
  expireLapsed(now: Date, limit: number, userId?: string): Promise<ExpiredRow[]>;
  /** 이전 카드를 바꾸지 않고 새 카드만 넣는다(카드 변경: RPC가 성공해야 이전 카드를 replaced로). */
  insertDetachedBillingMethod(input: NewBillingMethod): Promise<BillingMethodRecord>;
  replaceCard(sessionId: string, userId: string, methodId: string, result: unknown): Promise<ReplaceCardOutcome>;
  getOrderDetail(orderUuid: string): Promise<OrderDetail | null>;
  getOrderByOrderId(orderId: string): Promise<OrderDetail | null>;
  /** 결제내역(최신순, 커서). pending·unknown은 빼고 돌려준다. */
  listOrders(userId: string, cursor: OrderCursor | null, limit: number): Promise<OrderDetail[]>;
  /** 실패 주문 마지막 시도 메시지(past_due 안내). */
  getLastFailedAttemptMessage(subscriptionId: string): Promise<string | null>;
  listStaleInflightOrders(createdBefore: Date, limit: number): Promise<PaymentOrderRecord[]>;
  /** 다시 조회할 실패 주문: recheck_until > now 이거나, 생성 7일 안이고 마지막 조회가 하루 넘은 것(G3). */
  listFailedOrdersToRecheck(now: Date, limit: number): Promise<PaymentOrderRecord[]>;
  touchOrderChecked(orderUuid: string, at: Date): Promise<void>;
  /** processing·confirming으로 updatedBefore보다 오래 멈춘 세션 중 주문이 연결된 것(G4). */
  listStuckSessions(updatedBefore: Date, limit: number): Promise<CheckoutSessionRecord[]>;
  /** duplicate·attention duplicate_paid이고 아직 취소되지 않은 주문(DQ-11 자동 전액 취소 대상). */
  listDuplicateOrdersToRefund(limit: number): Promise<OrderDetail[]>;
  requestRefund(input: RequestRefundInput): Promise<RequestRefundResult>;
  applyRefund(input: ApplyRefundInput): Promise<ApplyRefundResult>;
  /** idempotency_key로 이미 만든 환불(없으면 null). RPC billing_request_refund의 첫 판정(existing)과 같은 조회다(3-3). */
  findRefundByIdempotencyKey(idempotencyKey: string): Promise<RefundKeyRecord | null>;
  /** createdBefore보다 오래된 requested·unknown 환불(오래된 것부터). */
  listOpenRefunds(createdBefore: Date, limit: number): Promise<OpenRefund[]>;
  /** 미확정(requested·unknown) 환불 1건(같은 키 재전송에 저장된 amount·reason을 쓰기 위해, 3-2 §1.1). 닫혔거나 없으면 null. */
  getOpenRefund(refundId: string): Promise<OpenRefund | null>;
  /** 주문의 운영 표시(attention)를 바꾼다(중복 자동 취소 실패 → 반복 알림 중지). */
  setOrderAttention(orderUuid: string, attention: string | null): Promise<void>;

  // ── 결제 3-2 ──
  getLease(name: string): Promise<LeaseInfo | null>;
  /** RPC billing_record_toss_webhook(dedupe_key 멱등). */
  recordTossWebhook(input: TossWebhookRecordInput): Promise<TossWebhookRecordResult>;
  finishTossWebhook(input: FinishTossWebhookInput): Promise<boolean>;
  /** 다시 처리할 웹훅: received(저장 뒤 처리가 끝나지 않음)·failed 중 재시도 시각이 됐고 receivedBefore보다 오래된 BILLING_DELETED. */
  listTossWebhooksToRetry(now: Date, receivedBefore: Date, limit: number): Promise<PendingTossWebhook[]>;
  /** RPC billing_mark_method_deleted. 구독 상태는 바꾸지 않는다. */
  markMethodDeleted(fingerprint: string, now: Date): Promise<MarkMethodDeletedResult>;
  /** 지문이 비어 있는 카드(백필 대상, 오래된 것부터). */
  listMethodsWithoutFingerprint(limit: number): Promise<MethodWithoutFingerprint[]>;
  setMethodFingerprint(methodId: string, fingerprint: string): Promise<SetFingerprintOutcome>;
  /** RPC billing_note_refund_resend — 재전송 횟수·마지막 토스 응답·다음 재전송 시각. */
  noteRefundResend(input: NoteRefundResendInput): Promise<{ applied: boolean; resendCount: number; sameErrorCount: number }>;
  /** RPC billing_sync_external_cancel — 토스 쪽 취소를 주문에 반영(주문만). */
  syncExternalCancel(orderUuid: string, cancels: ExternalCancel[]): Promise<ExternalCancelResult>;
  saveReconcileReport(input: ReconcileReportInput): Promise<void>;
  /** run_date가 [fromDate, toDate]인 보고서(최신순). 날짜는 KST "YYYY-MM-DD". */
  listReconcileReports(fromDate: string, toDate: string): Promise<ReconcileReportRow[]>;
  /** created_at이 [start, end)인 주문(일일 대조 비교 대상). */
  listOrdersCreatedBetween(start: Date, end: Date, limit: number): Promise<ReconcileOrder[]>;
  getOrdersByOrderIds(orderIds: readonly string[]): Promise<ReconcileOrder[]>;
  listRefundsForOrders(orderUuids: readonly string[]): Promise<RefundLedgerRow[]>;
  touchOrderFullCheck(orderUuid: string, at: Date): Promise<void>;
  /** RPC billing_list_renewal_preview(읽기 전용). */
  listRenewalPreview(from: Date, to: Date, limit: number): Promise<RenewalPreviewRow[]>;
  /** RPC billing_claim_overdue_alerts — 결제일당 1회만 돌려준다. */
  claimOverdueAlerts(now: Date, limit: number): Promise<OverdueAlertRow[]>;
}

export const OPS_SETTINGS_TTL_MS = 60_000;
const SUBSCRIPTION_STATUSES: readonly SubscriptionStatus[] = ["incomplete", "active", "cancel_scheduled", "past_due", "expired", "refunded"];
const OPEN_STATUSES: readonly SubscriptionStatus[] = ["incomplete", "active", "cancel_scheduled", "past_due"];
const CANCEL_SOURCES: readonly CancelSource[] = ["user", "guardian_revoked", "card_deleted", "admin", "app_store", "user_refund"];
const REFUND_STATUSES: readonly RefundStatus[] = ["requested", "done", "failed", "unknown"];
const WEBHOOK_STATUSES: readonly TossWebhookStatus[] = ["received", "processed", "ignored", "failed"];
const PREDICTIONS: readonly RenewalPrediction[] = ["ok", "no_card", "guardian_missing", "inflight", "already_ordered"];
const OPEN_REFUND_COLUMNS_V31 = "id,payment_order_id,amount,reason,idempotency_key,status,requested_by,created_at";
const OPEN_REFUND_COLUMNS = `${OPEN_REFUND_COLUMNS_V31},resend_count,next_check_at,last_toss_code,same_error_count`;
/** 웹훅 재처리 최대 시도(초과하면 대상에서 빠진다 — 운영 확인). */
export const TOSS_WEBHOOK_MAX_ATTEMPTS = 20;
const MANAGED_COLUMNS =
  "id,user_id,plan_id,provider,status,billing_method_id,billing_anchor_day,current_period_start,current_period_end,next_billing_at,cancel_requested_at,cancel_source,last_renewal_failed_at,created_at,apple_auto_renew,apple_environment";
const ORDER_COLUMNS = "id,order_id,user_id,subscription_id,kind,period_start,period_end,amount,order_name,status,created_at";
const ORDER_DETAIL_COLUMNS = `${ORDER_COLUMNS},payment_key,receipt_url,approved_amount,canceled_amount,paid_at,attention`;
const SESSION_COLUMNS =
  "id,user_id,consent_id,kind,status,auth_key_hash,billing_method_id,subscription_id,payment_order_id,result,expires_at,created_at,updated_at,target_subscription_id";
const METHOD_COLUMNS = "id,user_id,billing_key_encrypted,card_company,card_number_masked,card_type,status";
const DAY_MS = 24 * 60 * 60 * 1000;

function asRow(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function toDate(value: unknown): Date | null {
  if (typeof value !== "string" || value === "") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function requireStr(value: unknown, field: string): string {
  if (typeof value !== "string") throw new Error(`[billingOpsRepository] ${field} 값이 올바르지 않습니다.`);
  return value;
}

function numOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function oneOfOrNull<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : null;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  const parsed = oneOfOrNull(value, allowed);
  if (parsed === null) throw new Error(`[billingOpsRepository] ${field} 값이 올바르지 않습니다.`);
  return parsed;
}

function rows(data: unknown): Record<string, unknown>[] {
  return Array.isArray(data) ? data.map(asRow) : [];
}

export function mapManagedSubscription(row: Record<string, unknown>): ManagedSubscription {
  const created = toDate(row["created_at"]);
  return {
    id: requireStr(row["id"], "subscriptions.id"),
    // 탈퇴 회원은 null(FK set null). 값을 지어내지 않는다.
    userId: str(row["user_id"]),
    planId: requireStr(row["plan_id"], "subscriptions.plan_id"),
    provider: oneOf<BillingProvider>(row["provider"], ["toss", "apple"], "subscriptions.provider"),
    status: oneOf(row["status"], SUBSCRIPTION_STATUSES, "subscriptions.status"),
    billingMethodId: str(row["billing_method_id"]),
    billingAnchorDay: numOrNull(row["billing_anchor_day"]),
    currentPeriodStart: toDate(row["current_period_start"]),
    currentPeriodEnd: toDate(row["current_period_end"]),
    nextBillingAt: toDate(row["next_billing_at"]),
    cancelRequestedAt: toDate(row["cancel_requested_at"]),
    cancelSource: oneOfOrNull(row["cancel_source"], CANCEL_SOURCES),
    lastRenewalFailedAt: toDate(row["last_renewal_failed_at"]),
    createdAt: created ?? new Date(0),
    appleAutoRenew: typeof row["apple_auto_renew"] === "boolean" ? row["apple_auto_renew"] : null,
    appleEnvironment: oneOfOrNull<"Production" | "Sandbox">(row["apple_environment"], ["Production", "Sandbox"]),
  };
}

function mapOrderDetail(row: Record<string, unknown>): OrderDetail {
  return {
    ...mapOrderRow(row),
    paymentKey: str(row["payment_key"]),
    receiptUrl: str(row["receipt_url"]),
    approvedAmount: numOrNull(row["approved_amount"]),
    canceledAmount: numOrNull(row["canceled_amount"]) ?? 0,
    paidAt: toDate(row["paid_at"]),
    attention: str(row["attention"]),
  };
}

const RECONCILE_ORDER_COLUMNS = `${ORDER_DETAIL_COLUMNS},last_full_check_at`;

function mapReconcileOrder(row: Record<string, unknown>): ReconcileOrder {
  return { ...mapOrderDetail(row), lastFullCheckAt: toDate(row["last_full_check_at"]) };
}

function mapOpenRefund(row: Record<string, unknown>): OpenRefund {
  return {
    id: requireStr(row["id"], "payment_refunds.id"),
    orderUuid: requireStr(row["payment_order_id"], "payment_refunds.payment_order_id"),
    amount: numOrNull(row["amount"]) ?? 0,
    reason: requireStr(row["reason"], "payment_refunds.reason"),
    idempotencyKey: requireStr(row["idempotency_key"], "payment_refunds.idempotency_key"),
    status: oneOf<"requested" | "unknown">(row["status"], ["requested", "unknown"], "payment_refunds.status"),
    requestedBy: requireStr(row["requested_by"], "payment_refunds.requested_by"),
    createdAt: toDate(row["created_at"]) ?? new Date(0),
    // 3-2 재전송 컬럼(적용 전이면 없음 → 0·null).
    resendCount: numOrNull(row["resend_count"]) ?? 0,
    nextCheckAt: toDate(row["next_check_at"]),
    lastTossCode: str(row["last_toss_code"]),
    sameErrorCount: numOrNull(row["same_error_count"]) ?? 0,
  };
}

function orderStatusOf(value: unknown): PaymentOrderStatus | null {
  return oneOfOrNull(value, ORDER_STATUSES);
}

function subscriptionStatusOf(value: unknown): SubscriptionStatus | null {
  return oneOfOrNull(value, SUBSCRIPTION_STATUSES);
}

function attemptPayload(attemptId: string | null, rawResponse: unknown): Record<string, unknown> {
  return { ...(attemptId ? { attempt_id: attemptId } : {}), raw_response: rawResponse ?? null };
}

export interface BillingOpsRepositoryOptions {
  settingsTtlMs?: number;
  nowMs?: () => number;
}

export function createBillingOpsRepository(
  getClient: () => SupabaseClient,
  { settingsTtlMs = OPS_SETTINGS_TTL_MS, nowMs = () => Date.now() }: BillingOpsRepositoryOptions = {},
): BillingOpsRepository {
  let cachedSettings: { value: OpsSettings | null; loadedAt: number } | null = null;
  let warnedMissing = false;

  async function rpc(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const response = await getClient().rpc(name, args);
    if (response.error) throw response.error;
    return asRow(response.data as unknown);
  }

  async function loadOpsSettings(): Promise<OpsSettings | null> {
    try {
      const { data, error } = await getClient().from("billing_settings").select("renewals_enabled,renewal_dry_run").eq("id", true).maybeSingle();
      if (error) {
        if (isMissingSchemaError(error)) {
          if (!warnedMissing) {
            warnedMissing = true;
            console.warn("[billingOpsRepository] 3단계 갱신 설정 컬럼이 없어 갱신을 닫습니다(3단계 SQL 적용 전).");
          }
          return null;
        }
        console.error("[billingOpsRepository] 갱신 설정 조회 실패 — 갱신을 닫습니다", error.code);
        return null;
      }
      if (!data) return null;
      const row = asRow(data);
      return { renewalsEnabled: row["renewals_enabled"] === true, renewalDryRun: row["renewal_dry_run"] !== false };
    } catch (error) {
      console.error("[billingOpsRepository] 갱신 설정 조회 중 예외 — 갱신을 닫습니다", error instanceof Error ? error.message : "unknown");
      return null;
    }
  }

  return {
    async getOpsSettings() {
      if (cachedSettings && nowMs() - cachedSettings.loadedAt < settingsTtlMs) return cachedSettings.value;
      const value = await loadOpsSettings();
      cachedSettings = { value, loadedAt: nowMs() };
      return value;
    },

    async tryAcquireLease(name, holder, ttlSeconds) {
      const response = await getClient().rpc("billing_try_acquire_lease", { p_name: name, p_holder: holder, p_ttl_seconds: ttlSeconds });
      if (response.error) throw response.error;
      return response.data === true;
    },

    async releaseLease(name, holder, result) {
      const response = await getClient().rpc("billing_release_lease", { p_name: name, p_holder: holder, p_result: result });
      if (response.error) throw response.error;
    },

    async getLatestSubscription(userId) {
      const client = getClient();
      const open = await client.from("subscriptions").select(MANAGED_COLUMNS).eq("user_id", userId).in("status", [...OPEN_STATUSES]).limit(1);
      if (open.error) throw open.error;
      const openRow = rows(open.data)[0];
      if (openRow) return mapManagedSubscription(openRow);
      const latest = await client.from("subscriptions").select(MANAGED_COLUMNS).eq("user_id", userId).order("created_at", { ascending: false }).limit(1);
      if (latest.error) throw latest.error;
      const latestRow = rows(latest.data)[0];
      return latestRow ? mapManagedSubscription(latestRow) : null;
    },

    async getSubscription(id) {
      const { data, error } = await getClient().from("subscriptions").select(MANAGED_COLUMNS).eq("id", id).maybeSingle();
      if (error) throw error;
      return data ? mapManagedSubscription(asRow(data)) : null;
    },

    async listDueRenewals(now, limit) {
      // next_billing_at + 3h <= now ⇔ next_billing_at <= now − 3h
      const dueBefore = new Date(now.getTime() - 3 * 60 * 60 * 1000).toISOString();
      const { data, error } = await getClient()
        .from("subscriptions")
        .select(MANAGED_COLUMNS)
        .eq("provider", "toss")
        .eq("status", "active")
        .lte("next_billing_at", dueBefore)
        .gt("current_period_end", now.toISOString())
        .order("next_billing_at", { ascending: true })
        .limit(limit);
      if (error) throw error;
      return rows(data).map(mapManagedSubscription);
    },

    async claimRenewal(input) {
      const row = await rpc("billing_claim_renewal", {
        p_subscription: input.subscriptionId,
        p_now: input.now.toISOString(),
        p_order_id: input.orderId,
        p_amount: input.amount,
        p_order_name: input.orderName,
        p_period_end: input.periodEnd.toISOString(),
      });
      const outcome = oneOfOrNull<ClaimRenewalOutcome>(row["outcome"], [
        "claimed",
        "existing",
        "busy",
        "not_due",
        "canceled",
        "no_card",
        "guardian_missing",
        "not_found",
      ]);
      if (!outcome) throw new Error("[billingOpsRepository] claim 응답이 올바르지 않습니다.");
      return { outcome, orderUuid: str(row["order_uuid"]) };
    },

    async applyPaidOrder(input) {
      const row = await rpc("billing_recover_paid_order", {
        p_order: input.orderUuid,
        p_payment_key: input.paymentKey,
        p_approved_at: input.approvedAt.toISOString(),
        p_period_end: input.periodEnd.toISOString(),
        p_anchor_day: input.anchorDay,
        p_receipt_url: input.receiptUrl,
        p_amount: input.amount,
        p_attempt: attemptPayload(input.attemptId, input.rawResponse),
      });
      return {
        applied: row["applied"] === true,
        orderStatus: orderStatusOf(row["order_status"]),
        duplicate: row["duplicate"] === true,
        subscriptionExtended: row["subscription_extended"] === true,
        subscriptionStatus: subscriptionStatusOf(row["subscription_status"]),
      };
    },

    async markRenewalFailed(input) {
      const row = await rpc("billing_mark_renewal_failed", {
        p_order: input.orderUuid,
        p_attempt: attemptPayload(input.attemptId, input.rawResponse),
        p_error_code: input.errorCode,
        p_error_message: input.errorMessage,
      });
      return { applied: row["applied"] === true, orderStatus: orderStatusOf(row["order_status"]), pastDue: row["past_due"] === true };
    },

    async recordPaymentDetails(orderUuid, details) {
      const patch: Record<string, unknown> = {};
      if (details.paymentKey) patch["payment_key"] = details.paymentKey;
      if (details.receiptUrl) patch["receipt_url"] = details.receiptUrl;
      if (details.approvedAmount !== null) patch["approved_amount"] = details.approvedAmount;
      if (Object.keys(patch).length === 0) return;
      const { error } = await getClient().from("payment_orders").update(patch).eq("id", orderUuid);
      if (error) throw error;
    },

    async cancelSubscription(userId, now) {
      const row = await rpc("billing_cancel_subscription", { p_user: userId, p_now: now.toISOString() });
      const outcome = oneOf<CancelRpcOutcome>(row["outcome"], ["scheduled", "already", "not_found", "managed_by_app_store", "not_cancellable"], "cancel.outcome");
      return { outcome, currentPeriodEnd: toDate(row["current_period_end"]) };
    },

    async undoCancel(userId, now) {
      const row = await rpc("billing_undo_cancel", { p_user: userId, p_now: now.toISOString() });
      const outcome = oneOf<UndoRpcOutcome>(
        row["outcome"],
        ["restored", "not_found", "managed_by_app_store", "cancel_not_scheduled", "period_ended", "guardian_missing", "not_undoable"],
        "undo.outcome",
      );
      return {
        outcome,
        subscriptionId: str(row["subscription_id"]),
        status: oneOfOrNull<"active" | "past_due">(row["status"], ["active", "past_due"]),
        currentPeriodEnd: toDate(row["current_period_end"]),
        nextBillingAt: toDate(row["next_billing_at"]),
        dueNow: row["due_now"] === true,
      };
    },

    async expireLapsed(now, limit, userId) {
      const response = await getClient().rpc("billing_expire_lapsed", {
        p_now: now.toISOString(),
        p_limit: limit,
        ...(userId ? { p_user: userId } : {}),
      });
      if (response.error) throw response.error;
      return rows(response.data as unknown).map((row) => ({
        subscriptionId: requireStr(row["subscription_id"], "expire.subscription_id"),
        userId: str(row["user_id"]),
        previousStatus: oneOf(row["previous_status"], SUBSCRIPTION_STATUSES, "expire.previous_status"),
      }));
    },

    async insertDetachedBillingMethod(input) {
      // 지문 컬럼이 없으면(3-2 SQL 적용 전) 지문 없이 1회 다시 넣는다(R1 호환 경로).
      const row = (await insertBillingMethodRow(getClient(), input, METHOD_COLUMNS))[0];
      if (!row) throw new Error("[billingOpsRepository] 카드를 저장하지 못했습니다.");
      return {
        id: requireStr(row["id"], "billing_methods.id"),
        userId: requireStr(row["user_id"], "billing_methods.user_id"),
        billingKeyEncrypted: requireStr(row["billing_key_encrypted"], "billing_methods.billing_key_encrypted"),
        cardCompany: str(row["card_company"]),
        cardNumberMasked: str(row["card_number_masked"]),
        cardType: str(row["card_type"]),
        status: oneOf<"active" | "replaced" | "deleted">(row["status"], ["active", "replaced", "deleted"], "billing_methods.status"),
      };
    },

    async replaceCard(sessionId, userId, methodId, result) {
      const row = await rpc("billing_replace_card", { p_session: sessionId, p_user: userId, p_new_method: methodId, p_result: result });
      return oneOf<ReplaceCardOutcome>(row["outcome"], ["replaced", "already", "invalid_session", "subscription_closed", "invalid_method"], "replace.outcome");
    },

    async getOrderDetail(orderUuid) {
      const { data, error } = await getClient().from("payment_orders").select(ORDER_DETAIL_COLUMNS).eq("id", orderUuid).maybeSingle();
      if (error) throw error;
      return data ? mapOrderDetail(asRow(data)) : null;
    },

    async getOrderByOrderId(orderId) {
      const { data, error } = await getClient().from("payment_orders").select(ORDER_DETAIL_COLUMNS).eq("order_id", orderId).maybeSingle();
      if (error) throw error;
      return data ? mapOrderDetail(asRow(data)) : null;
    },

    async listOrders(userId, cursor, limit) {
      let query = getClient()
        .from("payment_orders")
        .select(ORDER_DETAIL_COLUMNS)
        .eq("user_id", userId)
        .not("status", "in", "(pending,unknown)");
      if (cursor) {
        const at = cursor.createdAt.toISOString();
        query = query.or(`created_at.lt.${at},and(created_at.eq.${at},id.lt.${cursor.id})`);
      }
      const { data, error } = await query.order("created_at", { ascending: false }).order("id", { ascending: false }).limit(limit);
      if (error) throw error;
      return rows(data).map(mapOrderDetail);
    },

    async getLastFailedAttemptMessage(subscriptionId) {
      const client = getClient();
      const { data: orders, error } = await client
        .from("payment_orders")
        .select("id")
        .eq("subscription_id", subscriptionId)
        .eq("status", "failed")
        .order("created_at", { ascending: false })
        .limit(1);
      if (error) throw error;
      const order = rows(orders)[0];
      if (!order) return null;
      const { data: attempts, error: attemptError } = await client
        .from("payment_attempts")
        .select("error_message")
        .eq("payment_order_id", requireStr(order["id"], "payment_orders.id"))
        .eq("status", "failed")
        .order("requested_at", { ascending: false })
        .limit(1);
      if (attemptError) throw attemptError;
      const attempt = rows(attempts)[0];
      return attempt ? str(attempt["error_message"]) : null;
    },

    async listStaleInflightOrders(createdBefore, limit) {
      const { data, error } = await getClient()
        .from("payment_orders")
        .select(ORDER_COLUMNS)
        .in("status", ["pending", "unknown"])
        .lt("created_at", createdBefore.toISOString())
        .order("created_at", { ascending: true })
        .limit(limit);
      if (error) throw error;
      return rows(data).map(mapOrderRow);
    },

    async listFailedOrdersToRecheck(now, limit) {
      const nowIso = now.toISOString();
      const weekAgo = new Date(now.getTime() - 7 * DAY_MS).toISOString();
      const dayAgo = new Date(now.getTime() - DAY_MS).toISOString();
      const { data, error } = await getClient()
        .from("payment_orders")
        .select(ORDER_COLUMNS)
        .eq("status", "failed")
        .gt("created_at", weekAgo)
        .or(`recheck_until.gt.${nowIso},last_checked_at.is.null,last_checked_at.lt.${dayAgo}`)
        .order("created_at", { ascending: true })
        .limit(limit);
      if (error) throw error;
      return rows(data).map(mapOrderRow);
    },

    async touchOrderChecked(orderUuid, at) {
      const { error } = await getClient().from("payment_orders").update({ last_checked_at: at.toISOString() }).eq("id", orderUuid);
      if (error) throw error;
    },

    async listStuckSessions(updatedBefore, limit) {
      const { data, error } = await getClient()
        .from("billing_checkout_sessions")
        .select(SESSION_COLUMNS)
        .in("status", ["processing", "confirming"])
        .not("payment_order_id", "is", null)
        .lt("updated_at", updatedBefore.toISOString())
        .limit(limit);
      if (error) throw error;
      return rows(data).map(mapSessionRow);
    },

    async listDuplicateOrdersToRefund(limit) {
      const { data, error } = await getClient()
        .from("payment_orders")
        .select(ORDER_DETAIL_COLUMNS)
        .eq("status", "duplicate")
        .eq("attention", "duplicate_paid")
        .order("created_at", { ascending: true })
        .limit(limit);
      if (error) throw error;
      return rows(data).map(mapOrderDetail);
    },

    async requestRefund(input) {
      const row = await rpc("billing_request_refund", {
        p_order: input.orderUuid,
        p_amount: input.amount,
        p_reason: input.reason,
        p_requested_by: input.requestedBy,
        p_action: input.action,
        p_idempotency_key: input.idempotencyKey,
      });
      return {
        outcome: oneOf<RequestRefundOutcome>(row["outcome"], ["created", "existing", "exceeds", "in_progress", "not_refundable", "not_found", "past_period"], "refund.outcome"),
        refundId: str(row["refund_id"]),
        status: oneOfOrNull(row["status"], REFUND_STATUSES),
        amount: numOrNull(row["amount"]),
        orderUuid: str(row["order_uuid"]),
        createdAt: toDate(row["created_at"]),
      };
    },

    async listOpenRefunds(createdBefore, limit) {
      const query = (columns: string) =>
        getClient()
          .from("payment_refunds")
          .select(columns)
          .in("status", ["requested", "unknown"])
          .lt("created_at", createdBefore.toISOString())
          .order("created_at", { ascending: true })
          .limit(limit);
      let { data, error } = await query(OPEN_REFUND_COLUMNS);
      if (error && isMissingSchemaError(error)) {
        // 3-2 SQL 적용 전(R1): 재전송 컬럼 없이 읽는다(재전송 상태는 0·null).
        ({ data, error } = await query(OPEN_REFUND_COLUMNS_V31));
      }
      if (error) throw error;
      return rows(data).map(mapOpenRefund);
    },

    async getOpenRefund(refundId) {
      const query = (columns: string) => getClient().from("payment_refunds").select(columns).eq("id", refundId).in("status", ["requested", "unknown"]).limit(1);
      let { data, error } = await query(OPEN_REFUND_COLUMNS);
      if (error && isMissingSchemaError(error)) ({ data, error } = await query(OPEN_REFUND_COLUMNS_V31));
      if (error) throw error;
      const row = rows(data)[0];
      return row ? mapOpenRefund(row) : null;
    },

    async setOrderAttention(orderUuid, attention) {
      const { error } = await getClient().from("payment_orders").update({ attention }).eq("id", orderUuid);
      if (error) throw error;
    },

    async applyRefund(input) {
      const row = await rpc("billing_apply_refund", {
        p_refund: input.refundId,
        p_status: input.status,
        p_tx_key: input.transactionKey,
        p_error_code: input.errorCode,
        p_raw: input.rawResponse ?? null,
      });
      return {
        applied: row["applied"] === true,
        status: oneOfOrNull(row["status"], REFUND_STATUSES),
        orderStatus: orderStatusOf(row["order_status"]),
        canceledAmount: numOrNull(row["canceled_amount"]) ?? 0,
        subscriptionStatus: subscriptionStatusOf(row["subscription_status"]),
        entitlementDowngraded: row["entitlement_downgraded"] === true,
      };
    },

    async findRefundByIdempotencyKey(idempotencyKey) {
      const { data, error } = await getClient().from("payment_refunds").select("payment_order_id,status").eq("idempotency_key", idempotencyKey).maybeSingle();
      if (error) throw error;
      if (!data) return null;
      const row = asRow(data);
      return {
        orderUuid: requireStr(row["payment_order_id"], "payment_refunds.payment_order_id"),
        status: oneOf(row["status"], REFUND_STATUSES, "payment_refunds.status"),
      };
    },

    async getLease(name) {
      const { data, error } = await getClient().from("billing_job_leases").select("last_started_at,last_finished_at,last_result").eq("name", name).maybeSingle();
      if (error) throw error;
      if (!data) return null;
      const row = asRow(data);
      const result = row["last_result"];
      return {
        lastStartedAt: toDate(row["last_started_at"]),
        lastFinishedAt: toDate(row["last_finished_at"]),
        lastResult: typeof result === "object" && result !== null && !Array.isArray(result) ? asRow(result) : null,
      };
    },

    async recordTossWebhook(input) {
      const row = await rpc("billing_record_toss_webhook", {
        p_dedupe_key: input.dedupeKey,
        p_event_id: input.eventId,
        p_event_type: input.eventType,
        p_event_created_at: input.eventCreatedAt ? input.eventCreatedAt.toISOString() : null,
        p_fingerprint: input.fingerprint,
        p_payload: input.payload,
        p_retried_count: input.retriedCount,
      });
      return {
        inserted: row["inserted"] === true,
        id: requireStr(row["id"], "toss_webhook_events.id"),
        status: oneOf(row["status"], WEBHOOK_STATUSES, "toss_webhook_events.status"),
      };
    },

    async finishTossWebhook(input) {
      const response = await getClient().rpc("billing_finish_toss_webhook", {
        p_id: input.id,
        p_status: input.status,
        p_outcome: input.outcome,
        p_error: input.error,
        p_next_attempt_at: input.nextAttemptAt ? input.nextAttemptAt.toISOString() : null,
      });
      if (response.error) throw response.error;
      return response.data === true;
    },

    async listTossWebhooksToRetry(now, receivedBefore, limit) {
      const { data, error } = await getClient()
        .from("toss_webhook_events")
        .select("id,event_type,billing_key_fingerprint,attempts,status")
        .in("status", ["received", "failed"])
        .eq("event_type", "BILLING_DELETED")
        .not("billing_key_fingerprint", "is", null)
        .lt("attempts", TOSS_WEBHOOK_MAX_ATTEMPTS)
        .lt("received_at", receivedBefore.toISOString())
        .or(`next_attempt_at.is.null,next_attempt_at.lte.${now.toISOString()}`)
        .order("received_at", { ascending: true })
        .limit(limit);
      if (error) throw error;
      return rows(data).map((row) => ({
        id: requireStr(row["id"], "toss_webhook_events.id"),
        eventType: str(row["event_type"]),
        fingerprint: str(row["billing_key_fingerprint"]),
        attempts: numOrNull(row["attempts"]) ?? 0,
        status: oneOf(row["status"], WEBHOOK_STATUSES, "toss_webhook_events.status"),
      }));
    },

    async markMethodDeleted(fingerprint, now) {
      const row = await rpc("billing_mark_method_deleted", { p_fingerprint: fingerprint, p_now: now.toISOString() });
      return {
        outcome: oneOf<MarkMethodDeletedOutcome>(row["outcome"], ["deleted", "already", "not_found", "pending_backfill"], "mark_deleted.outcome"),
        methodId: str(row["method_id"]),
        userId: str(row["user_id"]),
        inUse: row["in_use"] === true,
        subscriptionId: str(row["subscription_id"]),
        subscriptionStatus: subscriptionStatusOf(row["subscription_status"]),
        previousStatus: oneOfOrNull<"active" | "replaced" | "deleted">(row["previous_status"], ["active", "replaced", "deleted"]),
      };
    },

    async listMethodsWithoutFingerprint(limit) {
      const { data, error } = await getClient()
        .from("billing_methods")
        .select("id,user_id,billing_key_encrypted")
        .is("billing_key_fingerprint", null)
        .order("created_at", { ascending: true })
        .limit(limit);
      if (error) throw error;
      return rows(data).map((row) => ({
        id: requireStr(row["id"], "billing_methods.id"),
        userId: str(row["user_id"]),
        billingKeyEncrypted: requireStr(row["billing_key_encrypted"], "billing_methods.billing_key_encrypted"),
      }));
    },

    async setMethodFingerprint(methodId, fingerprint) {
      const row = await rpc("billing_set_method_fingerprint", { p_method: methodId, p_fingerprint: fingerprint });
      return oneOf<SetFingerprintOutcome>(row["outcome"], ["set", "already", "not_found", "conflict"], "set_fingerprint.outcome");
    },

    async noteRefundResend(input) {
      const row = await rpc("billing_note_refund_resend", {
        p_refund: input.refundId,
        p_code: input.code,
        p_http_status: input.httpStatus,
        p_next_check_at: input.nextCheckAt.toISOString(),
      });
      return { applied: row["applied"] === true, resendCount: numOrNull(row["resend_count"]) ?? 0, sameErrorCount: numOrNull(row["same_error_count"]) ?? 0 };
    },

    async syncExternalCancel(orderUuid, cancels) {
      const row = await rpc("billing_sync_external_cancel", {
        p_order: orderUuid,
        p_cancels: cancels.map((c) => ({ transaction_key: c.transactionKey, amount: c.amount, canceled_at: c.canceledAt })),
      });
      const ids = row["late_matched_refund_ids"];
      return {
        applied: row["applied"] === true,
        reason: oneOfOrNull<"not_found" | "not_paid" | "in_progress" | "no_gap">(row["reason"], ["not_found", "not_paid", "in_progress", "no_gap"]),
        externalCreated: numOrNull(row["external_created"]) ?? 0,
        lateMatched: numOrNull(row["late_matched"]) ?? 0,
        lateMatchedRefundIds: Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [],
        orderStatus: orderStatusOf(row["order_status"]),
        canceledAmount: numOrNull(row["canceled_amount"]) ?? 0,
      };
    },

    async saveReconcileReport(input) {
      const response = await getClient().rpc("billing_save_reconcile_report", {
        p_run_date: input.runDate,
        p_window_start: input.windowStart.toISOString(),
        p_window_end: input.windowEnd.toISOString(),
        p_toss_transactions: input.tossTransactions,
        p_orders_compared: input.ordersCompared,
        p_mismatches: input.mismatches,
        p_auto_fixed: input.autoFixed,
        p_partial: input.partial,
        p_details: input.details,
      });
      if (response.error) throw response.error;
    },

    async listReconcileReports(fromDay, toDay) {
      const { data, error } = await getClient()
        .from("billing_reconcile_reports")
        .select("run_date,window_start,window_end,toss_transactions,orders_compared,mismatches,auto_fixed,partial,runs,details,updated_at")
        .gte("run_date", fromDay)
        .lte("run_date", toDay)
        .order("run_date", { ascending: false })
        .limit(31);
      if (error) throw error;
      return rows(data).map((row) => ({
        runDate: requireStr(row["run_date"], "billing_reconcile_reports.run_date"),
        windowStart: toDate(row["window_start"]),
        windowEnd: toDate(row["window_end"]),
        tossTransactions: numOrNull(row["toss_transactions"]) ?? 0,
        ordersCompared: numOrNull(row["orders_compared"]) ?? 0,
        mismatches: numOrNull(row["mismatches"]) ?? 0,
        autoFixed: numOrNull(row["auto_fixed"]) ?? 0,
        partial: row["partial"] === true,
        runs: numOrNull(row["runs"]) ?? 0,
        details: Array.isArray(row["details"]) ? (row["details"] as unknown[]) : [],
        updatedAt: toDate(row["updated_at"]),
      }));
    },

    async listOrdersCreatedBetween(start, end, limit) {
      const { data, error } = await getClient()
        .from("payment_orders")
        .select(RECONCILE_ORDER_COLUMNS)
        .gte("created_at", start.toISOString())
        .lt("created_at", end.toISOString())
        .order("created_at", { ascending: true })
        .limit(limit);
      if (error) throw error;
      return rows(data).map(mapReconcileOrder);
    },

    async getOrdersByOrderIds(orderIds) {
      if (orderIds.length === 0) return [];
      const { data, error } = await getClient().from("payment_orders").select(RECONCILE_ORDER_COLUMNS).in("order_id", [...orderIds]);
      if (error) throw error;
      return rows(data).map(mapReconcileOrder);
    },

    async listRefundsForOrders(orderUuids) {
      if (orderUuids.length === 0) return [];
      const { data, error } = await getClient().from("payment_refunds").select("payment_order_id,amount,status").in("payment_order_id", [...orderUuids]);
      if (error) throw error;
      return rows(data).map((row) => ({
        orderUuid: requireStr(row["payment_order_id"], "payment_refunds.payment_order_id"),
        amount: numOrNull(row["amount"]) ?? 0,
        status: oneOf(row["status"], REFUND_STATUSES, "payment_refunds.status"),
      }));
    },

    async touchOrderFullCheck(orderUuid, at) {
      const { error } = await getClient().from("payment_orders").update({ last_full_check_at: at.toISOString() }).eq("id", orderUuid);
      if (error) throw error;
    },

    async listRenewalPreview(from, to, limit) {
      const response = await getClient().rpc("billing_list_renewal_preview", { p_from: from.toISOString(), p_to: to.toISOString(), p_limit: limit });
      if (response.error) throw response.error;
      const data: unknown = response.data;
      return (Array.isArray(data) ? data : []).map((item) => {
        const row = asRow(item);
        return {
          subscriptionId: requireStr(row["subscription_id"], "preview.subscription_id"),
          userId: str(row["user_id"]),
          nextBillingAt: toDate(row["next_billing_at"]),
          attemptAt: toDate(row["attempt_at"]),
          currentPeriodEnd: toDate(row["current_period_end"]),
          planId: requireStr(row["plan_id"], "preview.plan_id"),
          amount: numOrNull(row["amount"]),
          predicted: oneOf(row["predicted"], PREDICTIONS, "preview.predicted"),
        };
      });
    },

    async claimOverdueAlerts(now, limit) {
      const response = await getClient().rpc("billing_claim_overdue_alerts", { p_now: now.toISOString(), p_limit: limit });
      if (response.error) throw response.error;
      const data: unknown = response.data;
      return (Array.isArray(data) ? data : []).map((item) => {
        const row = asRow(item);
        return {
          subscriptionId: requireStr(row["subscription_id"], "overdue.subscription_id"),
          userId: str(row["user_id"]),
          billingDate: str(row["billing_date"]),
          orderStatus: orderStatusOf(row["order_status"]),
        };
      });
    },
  };
}

let defaultRepository: BillingOpsRepository | undefined;

/** 운영 기본 인스턴스. createApp만 쓰는 테스트에서는 tick·관리 API가 닫혀 있거나 fake를 주입하므로 DB를 부르지 않는다. */
export function getDefaultBillingOpsRepository(): BillingOpsRepository {
  defaultRepository ??= createBillingOpsRepository(getSupabaseServerClient);
  return defaultRepository;
}
