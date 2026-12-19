import type { SupabaseClient } from "@supabase/supabase-js";
import type { AgeDeclaration, SubscriptionStatus } from "shared-types";
import type { AppleEnvironment } from "../payments/apple/applePorts";
import { getSupabaseServerClient } from "../supabase/client";
import { isMissingSchemaError } from "./billingRepository";

/**
 * 결제 3A Apple 저장소(계획 §3.1). 1·2·3단계 저장소의 select 문자열은 바꾸지 않는다.
 * 여러 행을 함께 바꾸는 전이는 RPC(`billing_apple_*`, service_role만)다. Apple API 호출은 이 저장소 밖(서비스)에서 한다.
 * 3A 컬럼이 없으면(SQL 적용 전) 결제내역의 Apple 조회는 빈 목록으로 대신한다 — 토스 결제내역이 회귀하지 않게.
 */

export type AppleBoundVia = "transaction" | "notification" | "reconcile";
export type AppleEntitlementNote = "sandbox_not_allowed" | "other_provider_conflict" | "other_apple_subscription" | "owned_by_other_user" | "unbound";
export type AppleAttention = "minor_without_guardian" | "other_provider_conflict";
export type AppleApplyOutcome =
  | "applied"
  | "stale"
  | "owned_by_other_user"
  | "sandbox_not_allowed"
  | "other_provider_conflict"
  | "other_apple_subscription";
export type AppleNotificationStatus = "received" | "processing" | "processed" | "failed" | "ignored";
export type AppleNotificationSource = "webhook" | "history" | "test";

export interface AppleBinding {
  originalTransactionId: string;
  userId: string | null;
  environment: AppleEnvironment;
}

export interface AppleSnapshotInput {
  status: Exclude<SubscriptionStatus, "incomplete">;
  periodStart: Date | null;
  periodEnd: Date | null;
  autoRenew: boolean | null;
  statusCode: number;
  graceExpiresAt: Date | null;
  signedAt: Date;
  lastTransactionId: string;
}

export interface AppleTransactionInput {
  transactionId: string;
  originalTransactionId: string;
  productId: string;
  purchaseDate: Date | null;
  expiresDate: Date | null;
  /** 통화 기본 단위 정수(원). */
  price: number | null;
  currency: string | null;
  revocationDate: Date | null;
  revocationReason: string | null;
  appAccountToken: string | null;
  signedDate: Date;
  transactionReason: string | null;
  webOrderLineItemId: string | null;
  inAppOwnershipType: string | null;
  status: "paid" | "refunded" | "revoked";
  rawPayload: Record<string, unknown>;
}

export interface ApplySnapshotInput {
  userId: string;
  originalTransactionId: string;
  environment: AppleEnvironment;
  productId: string;
  appAccountToken: string | null;
  boundVia: AppleBoundVia;
  snapshot: AppleSnapshotInput;
  transactions: AppleTransactionInput[];
  allowEntitlement: boolean;
  now: Date;
}

export interface ApplySnapshotResult {
  outcome: AppleApplyOutcome;
  subscriptionId: string | null;
  previousStatus: SubscriptionStatus | null;
  status: SubscriptionStatus | null;
  currentPeriodEnd: Date | null;
  attention: string | null;
}

export interface RecordNotificationInput {
  notificationUUID: string;
  notificationType: string;
  subtype: string | null;
  originalTransactionId: string | null;
  environment: AppleEnvironment;
  signedDate: Date;
  payload: Record<string, unknown>;
  source: AppleNotificationSource;
}

export interface StoredNotification {
  id: string;
  notificationUUID: string;
  notificationType: string | null;
  subtype: string | null;
  originalTransactionId: string | null;
  environment: AppleEnvironment | null;
  status: AppleNotificationStatus;
  attempts: number;
  source: AppleNotificationSource;
  payload: Record<string, unknown>;
}

export interface FinishNotificationInput {
  id: string;
  status: "processed" | "failed" | "ignored";
  outcome: string | null;
  error: string | null;
  nextAttemptAt: Date | null;
  releaseAttempt: boolean;
}

export interface AppleReconcileTarget {
  originalTransactionId: string;
  userId: string | null;
  environment: AppleEnvironment;
}

export interface AppleTransactionRecord {
  id: string;
  transactionId: string;
  purchaseDate: Date | null;
  expiresDate: Date | null;
  price: number | null;
  currency: string | null;
  status: "paid" | "refunded" | "revoked";
  createdAt: Date;
}

export interface AppleTransactionCursor {
  sortAt: Date;
  id: string;
}

export interface NewAppleConsent {
  userId: string;
  consentedAt: Date;
  termsVersion: string;
  refundPolicyVersion: string;
  shownAmount: number;
  shownDisplayPrice: string;
  shownInterval: string;
  appleProductId: string;
  ageDeclaration: AgeDeclaration;
  ageDeclaredAt: Date;
  guardianConsentId: string | null;
}

export interface LeaseInfo {
  lastFinishedAt: Date | null;
  lastResult: Record<string, unknown> | null;
}

export interface AppleBillingRepository {
  /** DB 스위치 `billing_settings.apple_iap_enabled`(구매 자격 확인에만 쓴다). 실패하면 false. 60초 캐시. */
  getAppleIapEnabled(): Promise<boolean>;
  getAppleProductId(planId: string): Promise<string | null>;
  getBinding(originalTransactionId: string): Promise<AppleBinding | null>;
  findUserByCustomerKey(customerKey: string): Promise<string | null>;
  applySnapshot(input: ApplySnapshotInput): Promise<ApplySnapshotResult>;
  /** Apple 구독 행의 attention을 바꾼다(미성년 무동의 표시). */
  setSubscriptionAttention(subscriptionId: string, attention: AppleAttention | null): Promise<void>;
  recordNotification(input: RecordNotificationInput): Promise<{ inserted: boolean; id: string; status: AppleNotificationStatus }>;
  claimNotification(id: string, now: Date, ttlSeconds: number, maxAttempts: number): Promise<boolean>;
  finishNotification(input: FinishNotificationInput): Promise<boolean>;
  getNotification(id: string): Promise<StoredNotification | null>;
  /** received·failed이고 재시도 시각이 된 것 + 잠금이 지난 processing(오래된 것부터). */
  listNotificationsToProcess(now: Date, limit: number): Promise<StoredNotification[]>;
  /** 진행 중 Apple 구독 전체 + expiredSince 뒤에 갱신된 닫힌 Apple 구독. */
  listSubscriptionsToReconcile(expiredSince: Date, limit: number): Promise<AppleReconcileTarget[]>;
  /** binding은 있지만 구독 행이 없는 otid(충돌로 보류된 거래). */
  listBindingsWithoutSubscription(limit: number): Promise<AppleReconcileTarget[]>;
  /** 결제내역(purchase_date desc, id desc). 3A 컬럼이 없으면 빈 목록. */
  listAppleTransactions(userId: string, cursor: AppleTransactionCursor | null, limit: number): Promise<AppleTransactionRecord[]>;
  insertAppleConsent(input: NewAppleConsent): Promise<string>;
  getLease(name: string): Promise<LeaseInfo | null>;
}

const APPLE_SETTINGS_TTL_MS = 60_000;
const SUBSCRIPTION_STATUSES: readonly SubscriptionStatus[] = ["incomplete", "active", "cancel_scheduled", "past_due", "expired", "refunded"];
const NOTIFICATION_STATUSES: readonly AppleNotificationStatus[] = ["received", "processing", "processed", "failed", "ignored"];
const NOTIFICATION_COLUMNS = "id,notification_uuid,notification_type,subtype,original_transaction_id,environment,status,attempts,source,raw_payload";
const TX_COLUMNS = "id,transaction_id,purchase_date,expires_date,price,currency,status,created_at";

function asRow(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function rows(data: unknown): Record<string, unknown>[] {
  return Array.isArray(data) ? data.map(asRow) : [];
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
  if (typeof value !== "string") throw new Error(`[appleBillingRepository] ${field} 값이 올바르지 않습니다.`);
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

function envOrNull(value: unknown): AppleEnvironment | null {
  return value === "Production" || value === "Sandbox" ? value : null;
}

function iso(date: Date | null): string | null {
  return date ? date.toISOString() : null;
}

function mapNotification(row: Record<string, unknown>): StoredNotification {
  return {
    id: requireStr(row["id"], "apple_notifications.id"),
    notificationUUID: requireStr(row["notification_uuid"], "apple_notifications.notification_uuid"),
    notificationType: str(row["notification_type"]),
    subtype: str(row["subtype"]),
    originalTransactionId: str(row["original_transaction_id"]),
    environment: envOrNull(row["environment"]),
    status: oneOfOrNull(row["status"], NOTIFICATION_STATUSES) ?? "received",
    attempts: numOrNull(row["attempts"]) ?? 0,
    source: oneOfOrNull<AppleNotificationSource>(row["source"], ["webhook", "history", "test"]) ?? "webhook",
    payload: asRow(row["raw_payload"]),
  };
}

function mapTransaction(row: Record<string, unknown>): AppleTransactionRecord {
  return {
    id: requireStr(row["id"], "apple_transactions.id"),
    transactionId: requireStr(row["transaction_id"], "apple_transactions.transaction_id"),
    purchaseDate: toDate(row["purchase_date"]),
    expiresDate: toDate(row["expires_date"]),
    price: numOrNull(row["price"]),
    currency: str(row["currency"]),
    status: oneOfOrNull<"paid" | "refunded" | "revoked">(row["status"], ["paid", "refunded", "revoked"]) ?? "paid",
    createdAt: toDate(row["created_at"]) ?? new Date(0),
  };
}

function mapTarget(row: Record<string, unknown>, otidKey: string): AppleReconcileTarget | null {
  const otid = str(row[otidKey]);
  const environment = envOrNull(row["apple_environment"] ?? row["environment"]);
  if (!otid || !environment) return null;
  return { originalTransactionId: otid, userId: str(row["user_id"]), environment };
}

export function createAppleBillingRepository(getClient: () => SupabaseClient, nowMs: () => number = () => Date.now()): AppleBillingRepository {
  let cachedSwitch: { value: boolean; loadedAt: number } | null = null;
  let warnedMissing = false;

  async function rpc(name: string, args: Record<string, unknown>): Promise<unknown> {
    const response = await getClient().rpc(name, args);
    if (response.error) throw response.error;
    return response.data as unknown;
  }

  async function loadSwitch(): Promise<boolean> {
    try {
      const { data, error } = await getClient().from("billing_settings").select("apple_iap_enabled").eq("id", true).maybeSingle();
      if (error) {
        console.error("[appleBillingRepository] apple_iap_enabled 조회 실패 — 닫힘으로 봅니다", error.code);
        return false;
      }
      return asRow(data)["apple_iap_enabled"] === true;
    } catch (error) {
      console.error("[appleBillingRepository] apple_iap_enabled 조회 중 예외 — 닫힘으로 봅니다", error instanceof Error ? error.message : "unknown");
      return false;
    }
  }

  return {
    async getAppleIapEnabled() {
      if (cachedSwitch && nowMs() - cachedSwitch.loadedAt < APPLE_SETTINGS_TTL_MS) return cachedSwitch.value;
      const value = await loadSwitch();
      cachedSwitch = { value, loadedAt: nowMs() };
      return value;
    },

    async getAppleProductId(planId) {
      const { data, error } = await getClient().from("plans").select("apple_product_id").eq("id", planId).maybeSingle();
      if (error) throw error;
      const value = str(asRow(data)["apple_product_id"]);
      return value && value.trim() !== "" ? value : null;
    },

    async getBinding(otid) {
      const { data, error } = await getClient()
        .from("apple_subscription_bindings")
        .select("original_transaction_id,user_id,environment")
        .eq("original_transaction_id", otid)
        .maybeSingle();
      if (error) throw error;
      if (!data) return null;
      const row = asRow(data);
      const environment = envOrNull(row["environment"]);
      if (!environment) return null;
      return { originalTransactionId: requireStr(row["original_transaction_id"], "bindings.otid"), userId: str(row["user_id"]), environment };
    },

    async findUserByCustomerKey(customerKey) {
      const { data, error } = await getClient().from("profiles").select("id").eq("customer_key", customerKey).maybeSingle();
      if (error) throw error;
      return str(asRow(data)["id"]);
    },

    async applySnapshot(input) {
      const s = input.snapshot;
      const data = asRow(
        await rpc("billing_apple_apply_snapshot", {
          p_user: input.userId,
          p_otid: input.originalTransactionId,
          p_env: input.environment,
          p_product: input.productId,
          p_app_account_token: input.appAccountToken,
          p_bound_via: input.boundVia,
          p_snapshot: {
            status: s.status,
            period_start: iso(s.periodStart),
            period_end: iso(s.periodEnd),
            auto_renew: s.autoRenew,
            status_code: s.statusCode,
            grace_expires_at: iso(s.graceExpiresAt),
            signed_at: s.signedAt.toISOString(),
            last_transaction_id: s.lastTransactionId,
          },
          p_transactions: input.transactions.map((tx) => ({
            transaction_id: tx.transactionId,
            original_transaction_id: tx.originalTransactionId,
            product_id: tx.productId,
            purchase_date: iso(tx.purchaseDate),
            expires_date: iso(tx.expiresDate),
            price: tx.price,
            currency: tx.currency,
            revocation_date: iso(tx.revocationDate),
            revocation_reason: tx.revocationReason,
            app_account_token: tx.appAccountToken,
            signed_date: tx.signedDate.toISOString(),
            transaction_reason: tx.transactionReason,
            web_order_line_item_id: tx.webOrderLineItemId,
            in_app_ownership_type: tx.inAppOwnershipType,
            status: tx.status,
            raw_payload: tx.rawPayload,
          })),
          p_allow_entitlement: input.allowEntitlement,
          p_now: input.now.toISOString(),
        }),
      );
      const outcome = oneOfOrNull<AppleApplyOutcome>(data["outcome"], [
        "applied",
        "stale",
        "owned_by_other_user",
        "sandbox_not_allowed",
        "other_provider_conflict",
        "other_apple_subscription",
      ]);
      if (!outcome) throw new Error("[appleBillingRepository] apply_snapshot outcome 값이 올바르지 않습니다.");
      return {
        outcome,
        subscriptionId: str(data["subscription_id"]),
        previousStatus: oneOfOrNull(data["previous_status"], SUBSCRIPTION_STATUSES),
        status: oneOfOrNull(data["status"], SUBSCRIPTION_STATUSES),
        currentPeriodEnd: toDate(data["current_period_end"]),
        attention: str(data["attention"]),
      };
    },

    async setSubscriptionAttention(subscriptionId, attention) {
      const { error } = await getClient().from("subscriptions").update({ attention }).eq("id", subscriptionId).eq("provider", "apple");
      if (error) throw error;
    },

    async recordNotification(input) {
      const data = asRow(
        await rpc("billing_apple_record_notification", {
          p_uuid: input.notificationUUID,
          p_type: input.notificationType,
          p_subtype: input.subtype,
          p_otid: input.originalTransactionId,
          p_env: input.environment,
          p_signed_date: input.signedDate.toISOString(),
          p_payload: input.payload,
          p_source: input.source,
        }),
      );
      return {
        inserted: data["inserted"] === true,
        id: requireStr(data["id"], "record_notification.id"),
        status: oneOfOrNull(data["status"], NOTIFICATION_STATUSES) ?? "received",
      };
    },

    async claimNotification(id, now, ttlSeconds, maxAttempts) {
      return (
        (await rpc("billing_apple_claim_notification", { p_id: id, p_now: now.toISOString(), p_ttl_seconds: ttlSeconds, p_max_attempts: maxAttempts })) ===
        true
      );
    },

    async finishNotification(input) {
      return (
        (await rpc("billing_apple_finish_notification", {
          p_id: input.id,
          p_status: input.status,
          p_outcome: input.outcome,
          p_error: input.error,
          p_next_attempt_at: iso(input.nextAttemptAt),
          p_release_attempt: input.releaseAttempt,
        })) === true
      );
    },

    async getNotification(id) {
      const { data, error } = await getClient().from("apple_notifications").select(NOTIFICATION_COLUMNS).eq("id", id).maybeSingle();
      if (error) throw error;
      return data ? mapNotification(asRow(data)) : null;
    },

    async listNotificationsToProcess(now, limit) {
      const at = now.toISOString();
      const { data, error } = await getClient()
        .from("apple_notifications")
        .select(NOTIFICATION_COLUMNS)
        .or(
          `and(status.in.(received,failed),or(next_attempt_at.is.null,next_attempt_at.lte.${at})),and(status.eq.processing,locked_until.lt.${at})`,
        )
        .order("received_at", { ascending: true })
        .limit(limit);
      if (error) throw error;
      return rows(data).map(mapNotification);
    },

    async listSubscriptionsToReconcile(expiredSince, limit) {
      const { data, error } = await getClient()
        .from("subscriptions")
        .select("apple_original_transaction_id,user_id,apple_environment,status,updated_at")
        .eq("provider", "apple")
        .or(`status.in.(active,cancel_scheduled,past_due),updated_at.gte.${expiredSince.toISOString()}`)
        .order("updated_at", { ascending: true })
        .limit(limit);
      if (error) throw error;
      return rows(data).flatMap((row) => {
        const target = mapTarget(row, "apple_original_transaction_id");
        return target ? [target] : [];
      });
    },

    async listBindingsWithoutSubscription(limit) {
      // supabase-js로 anti-join을 쓰지 않는다: 최근 연결 순으로 가져와 구독 행이 있는 것을 뺀다.
      const client = getClient();
      const { data, error } = await client
        .from("apple_subscription_bindings")
        .select("original_transaction_id,user_id,environment")
        .not("user_id", "is", null)
        .order("bound_at", { ascending: false })
        .limit(limit * 4);
      if (error) throw error;
      const candidates = rows(data).flatMap((row) => {
        const target = mapTarget(row, "original_transaction_id");
        return target ? [target] : [];
      });
      if (candidates.length === 0) return [];
      const existing = await client
        .from("subscriptions")
        .select("apple_original_transaction_id")
        .in(
          "apple_original_transaction_id",
          candidates.map((c) => c.originalTransactionId),
        );
      if (existing.error) throw existing.error;
      const have = new Set(rows(existing.data).map((row) => str(row["apple_original_transaction_id"])));
      return candidates.filter((c) => !have.has(c.originalTransactionId)).slice(0, limit);
    },

    async listAppleTransactions(userId, cursor, limit) {
      let query = getClient().from("apple_transactions").select(TX_COLUMNS).eq("user_id", userId).not("purchase_date", "is", null);
      if (cursor) {
        const at = cursor.sortAt.toISOString();
        query = query.or(`purchase_date.lt.${at},and(purchase_date.eq.${at},id.lt.${cursor.id})`);
      }
      const { data, error } = await query.order("purchase_date", { ascending: false }).order("id", { ascending: false }).limit(limit);
      if (error) {
        if (isMissingSchemaError(error)) {
          if (!warnedMissing) {
            warnedMissing = true;
            console.warn("[appleBillingRepository] 3A 컬럼이 없어 결제내역의 Apple 거래를 생략합니다(3A SQL 적용 전).");
          }
          return [];
        }
        throw error;
      }
      return rows(data).map(mapTransaction);
    },

    async insertAppleConsent(input) {
      const { data, error } = await getClient()
        .from("subscription_consents")
        .insert({
          user_id: input.userId,
          consented_at: input.consentedAt.toISOString(),
          terms_version: input.termsVersion,
          refund_policy_version: input.refundPolicyVersion,
          shown_amount: input.shownAmount,
          shown_display_price: input.shownDisplayPrice,
          shown_interval: input.shownInterval,
          shown_next_billing_date: null,
          // IP·브라우저 정보는 저장하지 않는다(정책 2026-12 P1b). 컬럼 drop 전까지 null.
          ip: null,
          user_agent: null,
          age_declaration: input.ageDeclaration,
          age_declared_at: input.ageDeclaredAt.toISOString(),
          guardian_consent_id: input.guardianConsentId,
          provider: "apple",
          apple_product_id: input.appleProductId,
        })
        .select("id");
      if (error) throw error;
      const row = Array.isArray(data) && data.length > 0 ? asRow(data[0]) : null;
      return requireStr(row?.["id"], "subscription_consents.id");
    },

    async getLease(name) {
      const { data, error } = await getClient().from("billing_job_leases").select("last_finished_at,last_result").eq("name", name).maybeSingle();
      if (error) throw error;
      if (!data) return null;
      const row = asRow(data);
      const result = row["last_result"];
      return { lastFinishedAt: toDate(row["last_finished_at"]), lastResult: typeof result === "object" && result !== null ? asRow(result) : null };
    },
  };
}

let defaultRepository: AppleBillingRepository | undefined;

export function getDefaultAppleBillingRepository(): AppleBillingRepository {
  defaultRepository ??= createAppleBillingRepository(getSupabaseServerClient);
  return defaultRepository;
}
