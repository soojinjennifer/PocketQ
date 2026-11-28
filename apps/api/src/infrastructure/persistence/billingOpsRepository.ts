import type { SupabaseClient } from "@supabase/supabase-js";
import type { BillingProvider, SubscriptionStatus } from "shared-types";
import { getSupabaseServerClient } from "../supabase/client";
import {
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

export type CancelSource = "user" | "guardian_revoked" | "card_deleted" | "admin" | "app_store";

export interface OpsSettings {
  renewalsEnabled: boolean;
  renewalDryRun: boolean;
}

export interface ManagedSubscription {
  id: string;
  userId: string;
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

export type UndoRpcOutcome = "restored" | "not_found" | "managed_by_app_store" | "cancel_not_scheduled" | "period_ended" | "guardian_missing";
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

export type RequestRefundOutcome = "created" | "existing" | "exceeds" | "in_progress" | "not_refundable" | "not_found";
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
}

export interface OrderCursor {
  createdAt: Date;
  id: string;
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
  /** createdBefore보다 오래된 requested·unknown 환불(오래된 것부터). */
  listOpenRefunds(createdBefore: Date, limit: number): Promise<OpenRefund[]>;
  /** 주문의 운영 표시(attention)를 바꾼다(중복 자동 취소 실패 → 반복 알림 중지). */
  setOrderAttention(orderUuid: string, attention: string | null): Promise<void>;
}

export const OPS_SETTINGS_TTL_MS = 60_000;
const SUBSCRIPTION_STATUSES: readonly SubscriptionStatus[] = ["incomplete", "active", "cancel_scheduled", "past_due", "expired", "refunded"];
const OPEN_STATUSES: readonly SubscriptionStatus[] = ["incomplete", "active", "cancel_scheduled", "past_due"];
const CANCEL_SOURCES: readonly CancelSource[] = ["user", "guardian_revoked", "card_deleted", "admin", "app_store"];
const REFUND_STATUSES: readonly RefundStatus[] = ["requested", "done", "failed", "unknown"];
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
    userId: requireStr(row["user_id"], "subscriptions.user_id"),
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
        ["restored", "not_found", "managed_by_app_store", "cancel_not_scheduled", "period_ended", "guardian_missing"],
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
      const { data, error } = await getClient()
        .from("billing_methods")
        .insert({
          user_id: input.userId,
          billing_key_encrypted: input.billingKeyEncrypted,
          card_company: input.cardCompany,
          card_number_masked: input.cardNumberMasked,
          card_type: input.cardType,
          status: "active",
        })
        .select(METHOD_COLUMNS);
      if (error) throw error;
      const row = rows(data)[0];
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
        outcome: oneOf<RequestRefundOutcome>(row["outcome"], ["created", "existing", "exceeds", "in_progress", "not_refundable", "not_found"], "refund.outcome"),
        refundId: str(row["refund_id"]),
        status: oneOfOrNull(row["status"], REFUND_STATUSES),
        amount: numOrNull(row["amount"]),
        orderUuid: str(row["order_uuid"]),
        createdAt: toDate(row["created_at"]),
      };
    },

    async listOpenRefunds(createdBefore, limit) {
      const { data, error } = await getClient()
        .from("payment_refunds")
        .select("id,payment_order_id,amount,reason,idempotency_key,status,requested_by,created_at")
        .in("status", ["requested", "unknown"])
        .lt("created_at", createdBefore.toISOString())
        .order("created_at", { ascending: true })
        .limit(limit);
      if (error) throw error;
      return rows(data).map((row) => ({
        id: requireStr(row["id"], "payment_refunds.id"),
        orderUuid: requireStr(row["payment_order_id"], "payment_refunds.payment_order_id"),
        amount: numOrNull(row["amount"]) ?? 0,
        reason: requireStr(row["reason"], "payment_refunds.reason"),
        idempotencyKey: requireStr(row["idempotency_key"], "payment_refunds.idempotency_key"),
        status: oneOf<"requested" | "unknown">(row["status"], ["requested", "unknown"], "payment_refunds.status"),
        requestedBy: requireStr(row["requested_by"], "payment_refunds.requested_by"),
        createdAt: toDate(row["created_at"]) ?? new Date(0),
      }));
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
      };
    },
  };
}

let defaultRepository: BillingOpsRepository | undefined;

/** 운영 기본 인스턴스. createApp만 쓰는 테스트에서는 tick·관리 API가 닫혀 있거나 fake를 주입하므로 DB를 부르지 않는다. */
export function getDefaultBillingOpsRepository(): BillingOpsRepository {
  defaultRepository ??= createBillingOpsRepository(getSupabaseServerClient);
  return defaultRepository;
}
