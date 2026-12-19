import type { SupabaseClient } from "@supabase/supabase-js";
import type { AgeDeclaration, BillingProvider, CheckoutResult, SubscriptionStatus } from "shared-types";
import type { CheckoutSettings } from "../../modules/billing/checkoutAvailability";
import { generateCustomerKey } from "../../modules/billing/tokens";
import { getSupabaseServerClient } from "../supabase/client";
import { isMissingSchemaError } from "./billingRepository";

/**
 * 결제 Phase 2 쓰기 저장소(구독 신청·첫 결제). 1단계 `billingRepository`(판정용 읽기)는 그대로 두고 별도 파일로 둔다(F2·F6).
 *
 * 잠금·멱등(F4): supabase-js는 트랜잭션·advisory lock을 쓸 수 없다. 그래서
 * - 잠금 = 부분 고유 인덱스(23505) + 조건부 UPDATE(CAS, `... where status = 'started' returning`)
 * - 여러 행을 함께 바꾸는 상태 전이 = plpgsql RPC(`billing_apply_initial_payment` 등, service_role만 실행)
 * 토스 호출은 이 저장소 밖(서비스)에서 하고, 호출하는 동안 어떤 잠금도 잡지 않는다.
 */

export type CheckoutSessionStatus =
  | "started"
  | "confirming"
  | "succeeded"
  | "payment_failed"
  | "processing"
  | "auth_failed"
  | "superseded"
  | "expired";

/** duplicate(3단계): 토스는 승인했지만 같은 기간에 이미 승인된 주문이 있음 → 자동 전액 취소 대상. */
export type PaymentOrderStatus = "pending" | "paid" | "failed" | "unknown" | "canceled" | "partial_canceled" | "duplicate";
export type CheckoutSessionKind = "initial" | "retry_new_card" | "card_change";
export type PaymentOrderKind = "initial" | "renewal" | "retry";

export interface PlanRecord {
  id: string;
  name: string;
  currency: string;
  amount: number;
  interval: "month";
  isActive: boolean;
}

export interface BillingProfile {
  ageDeclaration: AgeDeclaration | null;
  ageDeclaredAt: Date | null;
  customerKey: string | null;
}

export interface SubscriptionRecord {
  id: string;
  /** 회원 id. 회원이 탈퇴하면(auth.users 삭제, FK set null) null — 결제·환불 기록은 법정 보관으로 남는다(정책 2026-12 P1b). */
  userId: string | null;
  planId: string;
  provider: BillingProvider;
  status: SubscriptionStatus;
  billingMethodId: string | null;
  currentPeriodEnd: Date | null;
}

export interface BillingMethodRecord {
  id: string;
  /** 회원 id. 탈퇴하면(FK set null) null. */
  userId: string | null;
  billingKeyEncrypted: string;
  cardCompany: string | null;
  cardNumberMasked: string | null;
  cardType: string | null;
  status: "active" | "replaced" | "deleted";
}

export interface PaymentOrderRecord {
  id: string;
  orderId: string;
  /** 회원 id. 회원이 탈퇴하면(auth.users 삭제, FK set null) null — 결제·환불 기록은 법정 보관으로 남는다(정책 2026-12 P1b). */
  userId: string | null;
  subscriptionId: string;
  kind: PaymentOrderKind;
  periodStart: Date;
  periodEnd: Date;
  amount: number;
  orderName: string | null;
  status: PaymentOrderStatus;
  createdAt: Date;
}

export interface CheckoutSessionRecord {
  id: string;
  /** 회원 id. 탈퇴하면(FK set null) null. */
  userId: string | null;
  /** 카드 변경 세션(3단계)은 결제 동의가 아니므로 null. */
  consentId: string | null;
  kind: CheckoutSessionKind;
  /** 카드 변경 대상 구독(kind card_change). */
  targetSubscriptionId: string | null;
  status: CheckoutSessionStatus;
  authKeyHash: string | null;
  billingMethodId: string | null;
  subscriptionId: string | null;
  paymentOrderId: string | null;
  result: CheckoutResult | null;
  expiresAt: Date;
  createdAt: Date;
  /** 마지막 변경 시각(DB 트리거가 매 UPDATE마다 now()로 바꾼다). confirming 고착 판단에 쓴다. */
  updatedAt: Date;
}

export interface NewConsent {
  userId: string;
  consentedAt: Date;
  termsVersion: string;
  refundPolicyVersion: string;
  shownAmount: number;
  shownInterval: string;
  /** "YYYY-MM-DD"(KST). 화면에 보여 준 값(F13). */
  shownNextBillingDate: string | null;
  ageDeclaration: AgeDeclaration;
  ageDeclaredAt: Date;
  guardianConsentId: string | null;
}

export interface ConsentSummary {
  id: string;
  consentedAt: Date;
  termsVersion: string;
  refundPolicyVersion: string;
  shownAmount: number;
  shownInterval: string;
}

export interface NewOrder {
  orderId: string;
  userId: string;
  subscriptionId: string;
  kind: PaymentOrderKind;
  periodStart: Date;
  periodEnd: Date;
  amount: number;
  orderName: string;
}

export interface NewSession {
  userId: string;
  consentId: string;
  kind: "initial" | "retry_new_card";
  expiresAt: Date;
}

export interface NewBillingMethod {
  userId: string;
  billingKeyEncrypted: string;
  cardCompany: string | null;
  cardNumberMasked: string | null;
  cardType: string | null;
  /** 빌링키 지문(결제 3-2 §2, `billingKeyFingerprint.ts`). 없으면 tick 백필이 채운다. */
  billingKeyFingerprint?: string | null;
}

let warnedFingerprintColumn = false;

/**
 * billing_methods insert(공용, 결제 3-2 R1 호환 경로): 지문 컬럼과 함께 넣고, 컬럼이 없으면(3-2 SQL 적용 전 — 42703·PGRST204)
 * 지문 없이 **한 번만** 다시 넣는다. 다른 오류는 그대로 던진다. 지문이 빠진 행은 SQL 적용 뒤 tick 백필이 채운다.
 */
export async function insertBillingMethodRow(client: SupabaseClient, input: NewBillingMethod, select: string): Promise<Record<string, unknown>[]> {
  const base: Record<string, unknown> = {
    user_id: input.userId,
    billing_key_encrypted: input.billingKeyEncrypted,
    card_company: input.cardCompany,
    card_number_masked: input.cardNumberMasked,
    card_type: input.cardType,
    status: "active",
  };
  const fingerprint = input.billingKeyFingerprint ?? null;
  const first = await client.from("billing_methods").insert(fingerprint ? { ...base, billing_key_fingerprint: fingerprint } : base).select(select);
  if (!first.error) return Array.isArray(first.data) ? (first.data as unknown[]).map(asRow) : [];
  if (!fingerprint || !isMissingSchemaError(first.error)) throw first.error;
  if (!warnedFingerprintColumn) {
    warnedFingerprintColumn = true;
    console.warn("[billing] billing_methods.billing_key_fingerprint 컬럼이 없어 지문 없이 카드를 저장합니다(3-2 SQL 적용 전 — docs/DEPLOYMENT.md 적용 순서 확인).");
  }
  const retry = await client.from("billing_methods").insert(base).select(select);
  if (retry.error) throw retry.error;
  return Array.isArray(retry.data) ? (retry.data as unknown[]).map(asRow) : [];
}

export interface ApplyPaymentInput {
  orderUuid: string;
  paymentKey: string | null;
  approvedAt: Date;
  periodEnd: Date;
  anchorDay: number;
  attemptId: string | null;
  rawResponse: unknown;
}

export interface ApplyPaymentResult {
  applied: boolean;
  orderStatus: PaymentOrderStatus | null;
  subscriptionActivated: boolean;
}

export interface MarkFailedInput {
  orderUuid: string;
  attemptId: string | null;
  errorCode: string;
  errorMessage: string;
  rawResponse: unknown;
}

export interface SessionPatch {
  status?: CheckoutSessionStatus;
  result?: CheckoutResult | null;
  billingMethodId?: string;
  subscriptionId?: string;
  paymentOrderId?: string;
}

export interface BillingCheckoutRepository {
  /** 2단계 설정 컬럼만 따로 읽는다(F2). 컬럼·테이블이 없거나 실패하면 null(= 결제 닫힘). 60초 캐시. */
  getCheckoutSettings(): Promise<CheckoutSettings | null>;
  getPlan(planId: string): Promise<PlanRecord | null>;
  getProfile(userId: string): Promise<BillingProfile | null>;
  setAgeDeclaration(userId: string, declaration: AgeDeclaration, declaredAt: Date): Promise<BillingProfile | null>;
  /** customer_key가 없으면 UUID v4로 채운다(`where customer_key is null` 조건부 — 동시 요청에도 하나만 남는다). */
  ensureCustomerKey(userId: string): Promise<string>;
  /** 진행 중 구독(incomplete 포함, F6). 1단계 getOpenSubscriptions와 다르다. */
  getInProgressSubscription(userId: string): Promise<SubscriptionRecord | null>;
  /** incomplete 구독을 만든다. 23505(사용자당 진행 중 1개)면 기존 행을 돌려준다(§1.3-1). */
  createIncompleteSubscription(userId: string, planId: string, billingMethodId: string): Promise<SubscriptionRecord>;
  attachBillingMethod(subscriptionId: string, billingMethodId: string): Promise<void>;
  getBillingMethod(id: string): Promise<BillingMethodRecord | null>;
  /** 새 카드를 active로 넣고 같은 사용자의 이전 active 카드를 replaced로 바꾼다. */
  insertBillingMethod(input: NewBillingMethod): Promise<BillingMethodRecord>;
  findInflightOrder(userId: string): Promise<PaymentOrderRecord | null>;
  getOrder(orderUuid: string): Promise<PaymentOrderRecord | null>;
  /** 23505(진행 중 주문 1건 F3, 같은 기간 주문)면 conflict. */
  createOrder(input: NewOrder): Promise<{ order: PaymentOrderRecord } | { conflict: true }>;
  insertAttempt(paymentOrderUuid: string, idempotencyKey: string): Promise<string>;
  markOrderUnknown(orderUuid: string, attemptId: string | null): Promise<void>;
  /** 가장 최근 실패한 결제 시도의 토스 메시지(재결제 화면용). */
  getLastFailureMessage(subscriptionId: string): Promise<string | null>;
  applyInitialPayment(input: ApplyPaymentInput): Promise<ApplyPaymentResult>;
  markPaymentFailed(input: MarkFailedInput): Promise<{ applied: boolean; orderStatus: PaymentOrderStatus | null }>;
  insertConsent(input: NewConsent): Promise<string>;
  /** 가장 최근 토스 정기결제 동의(재결제 시 24시간 재사용 판단, Q-O7). */
  getLatestConsent(userId: string): Promise<ConsentSummary | null>;
  /** 만료된 열린 세션(started·confirming) → expired. */
  expireStaleSessions(userId: string, now: Date): Promise<void>;
  supersedeStartedSessions(userId: string): Promise<void>;
  /** 23505(열린 세션 1개)면 conflict. */
  createSession(input: NewSession): Promise<{ session: CheckoutSessionRecord } | { conflict: true }>;
  getSession(id: string): Promise<CheckoutSessionRecord | null>;
  /** CAS: started이고 만료 전인 본인 세션만 confirming으로 바꾸고 authKey 해시를 기록한다. 0행이면 null. */
  claimSession(id: string, userId: string, authKeyHash: string, now: Date): Promise<CheckoutSessionRecord | null>;
  /**
   * 고착된 confirming 세션 인수(CAS): 같은 authKey 해시이고 updated_at < staleBefore인 confirming 세션만 다시 잡는다.
   * UPDATE가 updated_at을 now()로 바꾸므로 동시에 인수하려는 요청 중 하나만 1행을 받는다. 0행이면 null.
   */
  takeOverStaleSession(id: string, userId: string, authKeyHash: string, staleBefore: Date): Promise<CheckoutSessionRecord | null>;
  updateSession(id: string, patch: SessionPatch): Promise<void>;
  updateSessionsForOrder(orderUuid: string, patch: { status: CheckoutSessionStatus; result: CheckoutResult }): Promise<void>;
  /** 카드 변경 세션(kind card_change, consent 없음, 3단계). 23505(열린 세션 1개)면 conflict. */
  createCardChangeSession(input: { userId: string; targetSubscriptionId: string; expiresAt: Date }): Promise<{ session: CheckoutSessionRecord } | { conflict: true }>;
}

export const CHECKOUT_SETTINGS_TTL_MS = 60_000;
const IN_PROGRESS_STATUSES: readonly SubscriptionStatus[] = ["incomplete", "active", "cancel_scheduled", "past_due"];
const SUBSCRIPTION_STATUSES: readonly SubscriptionStatus[] = [...IN_PROGRESS_STATUSES, "expired", "refunded"];
const SESSION_STATUSES: readonly CheckoutSessionStatus[] = [
  "started",
  "confirming",
  "succeeded",
  "payment_failed",
  "processing",
  "auth_failed",
  "superseded",
  "expired",
];
export const ORDER_STATUSES: readonly PaymentOrderStatus[] = ["pending", "paid", "failed", "unknown", "canceled", "partial_canceled", "duplicate"];
const SESSION_KINDS: readonly CheckoutSessionKind[] = ["initial", "retry_new_card", "card_change"];

export function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "23505";
}

function toDate(value: unknown): Date | null {
  if (typeof value !== "string" || value === "") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function requireDate(value: unknown, field: string): Date {
  const date = toDate(value);
  if (!date) throw new Error(`[billingCheckoutRepository] ${field} 값이 올바르지 않습니다.`);
  return date;
}

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function requireStr(value: unknown, field: string): string {
  if (typeof value !== "string") throw new Error(`[billingCheckoutRepository] ${field} 값이 올바르지 않습니다.`);
  return value;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  if (typeof value === "string" && (allowed as readonly string[]).includes(value)) return value as T;
  throw new Error(`[billingCheckoutRepository] ${field} 값이 올바르지 않습니다.`);
}

function isAgeDeclaration(value: unknown): value is AgeDeclaration {
  return value === "adult_19_plus" || value === "minor_under_19";
}

function asRow(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function isCheckoutResult(value: unknown): value is CheckoutResult {
  const row = asRow(value);
  return row["outcome"] === "succeeded" || row["outcome"] === "payment_failed" || row["outcome"] === "processing" || row["outcome"] === "auth_failed";
}

const SUBSCRIPTION_COLUMNS = "id,user_id,plan_id,provider,status,billing_method_id,current_period_end";
const ORDER_COLUMNS = "id,order_id,user_id,subscription_id,kind,period_start,period_end,amount,order_name,status,created_at";
/** 2단계 세션 컬럼. 3단계 컬럼(target_subscription_id)은 카드 변경 전용 조회에서만 읽는다(3단계 SQL 미적용 DB에서도 2단계가 돈다). */
const SESSION_COLUMNS =
  "id,user_id,consent_id,kind,status,auth_key_hash,billing_method_id,subscription_id,payment_order_id,result,expires_at,created_at,updated_at";
export const CARD_CHANGE_SESSION_COLUMNS = `${SESSION_COLUMNS},target_subscription_id`;
const METHOD_COLUMNS = "id,user_id,billing_key_encrypted,card_company,card_number_masked,card_type,status";

export function mapSubscriptionRow(row: Record<string, unknown>): SubscriptionRecord {
  return mapSubscription(row);
}

export function mapOrderRow(row: Record<string, unknown>): PaymentOrderRecord {
  return mapOrder(row);
}

export function mapSessionRow(row: Record<string, unknown>): CheckoutSessionRecord {
  return mapSession(row);
}

function mapSubscription(row: Record<string, unknown>): SubscriptionRecord {
  return {
    id: requireStr(row["id"], "subscriptions.id"),
    // 탈퇴 회원은 null(FK set null). 값을 지어내지 않는다.
    userId: str(row["user_id"]),
    planId: requireStr(row["plan_id"], "subscriptions.plan_id"),
    provider: oneOf<BillingProvider>(row["provider"], ["toss", "apple"], "subscriptions.provider"),
    status: oneOf(row["status"], SUBSCRIPTION_STATUSES, "subscriptions.status"),
    billingMethodId: str(row["billing_method_id"]),
    currentPeriodEnd: toDate(row["current_period_end"]),
  };
}

function mapOrder(row: Record<string, unknown>): PaymentOrderRecord {
  return {
    id: requireStr(row["id"], "payment_orders.id"),
    orderId: requireStr(row["order_id"], "payment_orders.order_id"),
    // 탈퇴 회원은 null(FK set null). 환불 재전송·대사·관리자 환불이 이 주문을 계속 읽을 수 있어야 한다.
    userId: str(row["user_id"]),
    subscriptionId: requireStr(row["subscription_id"], "payment_orders.subscription_id"),
    kind: oneOf<PaymentOrderKind>(row["kind"], ["initial", "renewal", "retry"], "payment_orders.kind"),
    periodStart: requireDate(row["period_start"], "payment_orders.period_start"),
    periodEnd: requireDate(row["period_end"], "payment_orders.period_end"),
    amount: typeof row["amount"] === "number" ? row["amount"] : Number(row["amount"]),
    orderName: str(row["order_name"]),
    status: oneOf(row["status"], ORDER_STATUSES, "payment_orders.status"),
    createdAt: requireDate(row["created_at"], "payment_orders.created_at"),
  };
}

function mapSession(row: Record<string, unknown>): CheckoutSessionRecord {
  const result = row["result"];
  return {
    id: requireStr(row["id"], "billing_checkout_sessions.id"),
    // 탈퇴 회원은 null(FK set null) — 대사의 세션 고착 정리가 멈추지 않게 한다.
    userId: str(row["user_id"]),
    consentId: str(row["consent_id"]),
    kind: oneOf(row["kind"], SESSION_KINDS, "billing_checkout_sessions.kind"),
    targetSubscriptionId: str(row["target_subscription_id"]),
    status: oneOf(row["status"], SESSION_STATUSES, "billing_checkout_sessions.status"),
    authKeyHash: str(row["auth_key_hash"]),
    billingMethodId: str(row["billing_method_id"]),
    subscriptionId: str(row["subscription_id"]),
    paymentOrderId: str(row["payment_order_id"]),
    result: isCheckoutResult(result) ? result : null,
    expiresAt: requireDate(row["expires_at"], "billing_checkout_sessions.expires_at"),
    createdAt: requireDate(row["created_at"], "billing_checkout_sessions.created_at"),
    updatedAt: requireDate(row["updated_at"], "billing_checkout_sessions.updated_at"),
  };
}

function mapMethod(row: Record<string, unknown>): BillingMethodRecord {
  return {
    id: requireStr(row["id"], "billing_methods.id"),
    userId: str(row["user_id"]),
    billingKeyEncrypted: requireStr(row["billing_key_encrypted"], "billing_methods.billing_key_encrypted"),
    cardCompany: str(row["card_company"]),
    cardNumberMasked: str(row["card_number_masked"]),
    cardType: str(row["card_type"]),
    status: oneOf<"active" | "replaced" | "deleted">(row["status"], ["active", "replaced", "deleted"], "billing_methods.status"),
  };
}

export function mapCheckoutSettingsRow(row: Record<string, unknown>): CheckoutSettings {
  return {
    checkoutOpensAt: toDate(row["checkout_opens_at"]),
    paidTermsVersion: str(row["paid_terms_version"]),
    refundPolicyVersion: str(row["refund_policy_version"]),
    refundNotice: str(row["refund_notice"]),
    refundPolicyUrl: str(row["refund_policy_url"]),
  };
}

export interface BillingCheckoutRepositoryOptions {
  settingsTtlMs?: number;
  nowMs?: () => number;
}

export function createBillingCheckoutRepository(
  getClient: () => SupabaseClient,
  { settingsTtlMs = CHECKOUT_SETTINGS_TTL_MS, nowMs = () => Date.now() }: BillingCheckoutRepositoryOptions = {},
): BillingCheckoutRepository {
  let cachedSettings: { value: CheckoutSettings | null; loadedAt: number } | null = null;
  let warnedMissing = false;

  async function loadCheckoutSettings(): Promise<CheckoutSettings | null> {
    try {
      const { data, error } = await getClient()
        .from("billing_settings")
        .select("checkout_opens_at,paid_terms_version,refund_policy_version,refund_notice,refund_policy_url")
        .eq("id", true)
        .maybeSingle();
      if (error) {
        if (isMissingSchemaError(error)) {
          if (!warnedMissing) {
            warnedMissing = true;
            console.warn("[billingCheckoutRepository] 2단계 결제 설정 컬럼이 없어 결제를 닫습니다(2단계 SQL 적용 전).");
          }
          return null;
        }
        console.error("[billingCheckoutRepository] 결제 설정 조회 실패 — 결제를 닫습니다", error.code);
        return null;
      }
      if (!data) return null;
      return mapCheckoutSettingsRow(asRow(data));
    } catch (error) {
      console.error("[billingCheckoutRepository] 결제 설정 조회 중 예외 — 결제를 닫습니다", error instanceof Error ? error.message : "unknown");
      return null;
    }
  }

  return {
    async getCheckoutSettings() {
      if (cachedSettings && nowMs() - cachedSettings.loadedAt < settingsTtlMs) return cachedSettings.value;
      const value = await loadCheckoutSettings();
      cachedSettings = { value, loadedAt: nowMs() };
      return value;
    },

    async getPlan(planId) {
      const { data, error } = await getClient()
        .from("plans")
        .select("id,name,currency,amount,interval,is_active")
        .eq("id", planId)
        .maybeSingle();
      if (error) throw error;
      if (!data) return null;
      const row = asRow(data);
      return {
        id: requireStr(row["id"], "plans.id"),
        name: requireStr(row["name"], "plans.name"),
        currency: requireStr(row["currency"], "plans.currency"),
        amount: typeof row["amount"] === "number" ? row["amount"] : Number(row["amount"]),
        interval: oneOf<"month">(row["interval"], ["month"], "plans.interval"),
        isActive: row["is_active"] === true,
      };
    },

    async getProfile(userId) {
      const { data, error } = await getClient()
        .from("profiles")
        .select("age_declaration,age_declared_at,customer_key")
        .eq("id", userId)
        .maybeSingle();
      if (error) throw error;
      if (!data) return null;
      const row = asRow(data);
      return {
        ageDeclaration: isAgeDeclaration(row["age_declaration"]) ? row["age_declaration"] : null,
        ageDeclaredAt: toDate(row["age_declared_at"]),
        customerKey: str(row["customer_key"]),
      };
    },

    async setAgeDeclaration(userId, declaration, declaredAt) {
      const { data, error } = await getClient()
        .from("profiles")
        .update({ age_declaration: declaration, age_declared_at: declaredAt.toISOString() })
        .eq("id", userId)
        .select("age_declaration,age_declared_at,customer_key");
      if (error) throw error;
      const row = Array.isArray(data) && data.length > 0 ? asRow(data[0]) : null;
      if (!row) return null;
      return {
        ageDeclaration: isAgeDeclaration(row["age_declaration"]) ? row["age_declaration"] : null,
        ageDeclaredAt: toDate(row["age_declared_at"]),
        customerKey: str(row["customer_key"]),
      };
    },

    async ensureCustomerKey(userId) {
      const client = getClient();
      const { error } = await client
        .from("profiles")
        .update({ customer_key: generateCustomerKey() })
        .eq("id", userId)
        .is("customer_key", null);
      if (error) throw error;
      const { data, error: readError } = await client.from("profiles").select("customer_key").eq("id", userId).maybeSingle();
      if (readError) throw readError;
      const key = data ? str(asRow(data)["customer_key"]) : null;
      if (!key) throw new Error("[billingCheckoutRepository] customer_key를 만들지 못했습니다(profiles 행 없음).");
      return key;
    },

    async getInProgressSubscription(userId) {
      const { data, error } = await getClient()
        .from("subscriptions")
        .select(SUBSCRIPTION_COLUMNS)
        .eq("user_id", userId)
        .in("status", [...IN_PROGRESS_STATUSES])
        .limit(1);
      if (error) throw error;
      const row = Array.isArray(data) && data.length > 0 ? asRow(data[0]) : null;
      return row ? mapSubscription(row) : null;
    },

    async createIncompleteSubscription(userId, planId, billingMethodId) {
      const { data, error } = await getClient()
        .from("subscriptions")
        .insert({ user_id: userId, plan_id: planId, provider: "toss", status: "incomplete", billing_method_id: billingMethodId })
        .select(SUBSCRIPTION_COLUMNS);
      if (error) {
        if (!isUniqueViolation(error)) throw error;
        const existing = await this.getInProgressSubscription(userId);
        if (!existing) throw error;
        return existing;
      }
      const row = Array.isArray(data) && data.length > 0 ? asRow(data[0]) : null;
      if (!row) throw new Error("[billingCheckoutRepository] 구독을 만들지 못했습니다.");
      return mapSubscription(row);
    },

    async attachBillingMethod(subscriptionId, billingMethodId) {
      const { error } = await getClient()
        .from("subscriptions")
        .update({ billing_method_id: billingMethodId })
        .eq("id", subscriptionId)
        .eq("status", "incomplete");
      if (error) throw error;
    },

    async getBillingMethod(id) {
      const { data, error } = await getClient().from("billing_methods").select(METHOD_COLUMNS).eq("id", id).maybeSingle();
      if (error) throw error;
      return data ? mapMethod(asRow(data)) : null;
    },

    async insertBillingMethod(input) {
      const client = getClient();
      const row = (await insertBillingMethodRow(client, input, METHOD_COLUMNS))[0] ?? null;
      if (!row) throw new Error("[billingCheckoutRepository] 카드를 저장하지 못했습니다.");
      const method = mapMethod(row);
      const { error: replaceError } = await client
        .from("billing_methods")
        .update({ status: "replaced" })
        .eq("user_id", input.userId)
        .eq("status", "active")
        .neq("id", method.id);
      if (replaceError) console.error("[billingCheckoutRepository] 이전 카드를 replaced로 바꾸지 못했습니다", replaceError.code);
      return method;
    },

    async findInflightOrder(userId) {
      const { data, error } = await getClient()
        .from("payment_orders")
        .select(ORDER_COLUMNS)
        .eq("user_id", userId)
        .in("status", ["pending", "unknown"])
        .limit(1);
      if (error) throw error;
      const row = Array.isArray(data) && data.length > 0 ? asRow(data[0]) : null;
      return row ? mapOrder(row) : null;
    },

    async getOrder(orderUuid) {
      const { data, error } = await getClient().from("payment_orders").select(ORDER_COLUMNS).eq("id", orderUuid).maybeSingle();
      if (error) throw error;
      return data ? mapOrder(asRow(data)) : null;
    },

    async createOrder(input) {
      const { data, error } = await getClient()
        .from("payment_orders")
        .insert({
          order_id: input.orderId,
          user_id: input.userId,
          subscription_id: input.subscriptionId,
          kind: input.kind,
          period_start: input.periodStart.toISOString(),
          period_end: input.periodEnd.toISOString(),
          amount: input.amount,
          order_name: input.orderName,
          status: "pending",
        })
        .select(ORDER_COLUMNS);
      if (error) {
        if (isUniqueViolation(error)) return { conflict: true };
        throw error;
      }
      const row = Array.isArray(data) && data.length > 0 ? asRow(data[0]) : null;
      if (!row) throw new Error("[billingCheckoutRepository] 주문을 만들지 못했습니다.");
      return { order: mapOrder(row) };
    },

    async insertAttempt(paymentOrderUuid, idempotencyKey) {
      const { data, error } = await getClient()
        .from("payment_attempts")
        .insert({ payment_order_id: paymentOrderUuid, idempotency_key: idempotencyKey, status: "requested" })
        .select("id");
      if (error) throw error;
      const row = Array.isArray(data) && data.length > 0 ? asRow(data[0]) : null;
      return requireStr(row?.["id"], "payment_attempts.id");
    },

    async markOrderUnknown(orderUuid, attemptId) {
      const client = getClient();
      const { error } = await client.from("payment_orders").update({ status: "unknown" }).eq("id", orderUuid).eq("status", "pending");
      if (error) throw error;
      if (attemptId) {
        const { error: attemptError } = await client
          .from("payment_attempts")
          .update({ status: "unknown", responded_at: new Date().toISOString() })
          .eq("id", attemptId)
          .eq("status", "requested");
        if (attemptError) throw attemptError;
      }
    },

    async getLastFailureMessage(subscriptionId) {
      const client = getClient();
      const { data: orders, error } = await client
        .from("payment_orders")
        .select("id,created_at")
        .eq("subscription_id", subscriptionId)
        .eq("status", "failed")
        .order("created_at", { ascending: false })
        .limit(1);
      if (error) throw error;
      const order = Array.isArray(orders) && orders.length > 0 ? asRow(orders[0]) : null;
      if (!order) return null;
      const { data: attempts, error: attemptError } = await client
        .from("payment_attempts")
        .select("error_message,requested_at")
        .eq("payment_order_id", requireStr(order["id"], "payment_orders.id"))
        .eq("status", "failed")
        .order("requested_at", { ascending: false })
        .limit(1);
      if (attemptError) throw attemptError;
      const attempt = Array.isArray(attempts) && attempts.length > 0 ? asRow(attempts[0]) : null;
      return attempt ? str(attempt["error_message"]) : null;
    },

    async applyInitialPayment(input) {
      const response = await getClient().rpc("billing_apply_initial_payment", {
        p_order: input.orderUuid,
        p_payment_key: input.paymentKey,
        p_approved_at: input.approvedAt.toISOString(),
        p_period_end: input.periodEnd.toISOString(),
        p_anchor_day: input.anchorDay,
        p_attempt: { ...(input.attemptId ? { attempt_id: input.attemptId } : {}), raw_response: input.rawResponse },
      });
      if (response.error) throw response.error;
      const row = asRow(response.data as unknown);
      const orderStatus = row["order_status"];
      return {
        applied: row["applied"] === true,
        orderStatus: typeof orderStatus === "string" && (ORDER_STATUSES as readonly string[]).includes(orderStatus) ? (orderStatus as PaymentOrderStatus) : null,
        subscriptionActivated: row["subscription_activated"] === true,
      };
    },

    async markPaymentFailed(input) {
      const response = await getClient().rpc("billing_mark_payment_failed", {
        p_order: input.orderUuid,
        p_attempt: { ...(input.attemptId ? { attempt_id: input.attemptId } : {}), raw_response: input.rawResponse },
        p_error_code: input.errorCode,
        p_error_message: input.errorMessage,
      });
      if (response.error) throw response.error;
      const row = asRow(response.data as unknown);
      const orderStatus = row["order_status"];
      return {
        applied: row["applied"] === true,
        orderStatus: typeof orderStatus === "string" && (ORDER_STATUSES as readonly string[]).includes(orderStatus) ? (orderStatus as PaymentOrderStatus) : null,
      };
    },

    async insertConsent(input) {
      const { data, error } = await getClient()
        .from("subscription_consents")
        .insert({
          user_id: input.userId,
          consented_at: input.consentedAt.toISOString(),
          terms_version: input.termsVersion,
          refund_policy_version: input.refundPolicyVersion,
          shown_amount: input.shownAmount,
          shown_interval: input.shownInterval,
          shown_next_billing_date: input.shownNextBillingDate,
          // IP·브라우저 정보는 저장하지 않는다(정책 2026-12 P1b). 컬럼 drop 전까지 null.
          ip: null,
          user_agent: null,
          age_declaration: input.ageDeclaration,
          age_declared_at: input.ageDeclaredAt.toISOString(),
          guardian_consent_id: input.guardianConsentId,
          provider: "toss",
        })
        .select("id");
      if (error) throw error;
      const row = Array.isArray(data) && data.length > 0 ? asRow(data[0]) : null;
      return requireStr(row?.["id"], "subscription_consents.id");
    },

    async getLatestConsent(userId) {
      const { data, error } = await getClient()
        .from("subscription_consents")
        .select("id,consented_at,terms_version,refund_policy_version,shown_amount,shown_interval")
        .eq("user_id", userId)
        .eq("provider", "toss")
        .order("consented_at", { ascending: false })
        .limit(1);
      if (error) throw error;
      const row = Array.isArray(data) && data.length > 0 ? asRow(data[0]) : null;
      if (!row) return null;
      return {
        id: requireStr(row["id"], "subscription_consents.id"),
        consentedAt: requireDate(row["consented_at"], "subscription_consents.consented_at"),
        termsVersion: requireStr(row["terms_version"], "subscription_consents.terms_version"),
        refundPolicyVersion: requireStr(row["refund_policy_version"], "subscription_consents.refund_policy_version"),
        shownAmount: typeof row["shown_amount"] === "number" ? row["shown_amount"] : Number(row["shown_amount"]),
        shownInterval: requireStr(row["shown_interval"], "subscription_consents.shown_interval"),
      };
    },

    async expireStaleSessions(userId, now) {
      const { error } = await getClient()
        .from("billing_checkout_sessions")
        .update({ status: "expired" })
        .eq("user_id", userId)
        .in("status", ["started", "confirming"])
        .lt("expires_at", now.toISOString());
      if (error) throw error;
    },

    async supersedeStartedSessions(userId) {
      const { error } = await getClient()
        .from("billing_checkout_sessions")
        .update({ status: "superseded" })
        .eq("user_id", userId)
        .eq("status", "started");
      if (error) throw error;
    },

    async createSession(input) {
      const { data, error } = await getClient()
        .from("billing_checkout_sessions")
        .insert({
          user_id: input.userId,
          consent_id: input.consentId,
          kind: input.kind,
          status: "started",
          expires_at: input.expiresAt.toISOString(),
        })
        .select(SESSION_COLUMNS);
      if (error) {
        if (isUniqueViolation(error)) return { conflict: true };
        throw error;
      }
      const row = Array.isArray(data) && data.length > 0 ? asRow(data[0]) : null;
      if (!row) throw new Error("[billingCheckoutRepository] 결제 세션을 만들지 못했습니다.");
      return { session: mapSession(row) };
    },

    async getSession(id) {
      const { data, error } = await getClient().from("billing_checkout_sessions").select(SESSION_COLUMNS).eq("id", id).maybeSingle();
      if (error) {
        // uuid 형식이 아닌 checkoutId(22P02)는 "없음"으로 본다.
        if ((error as { code?: string }).code === "22P02") return null;
        throw error;
      }
      return data ? mapSession(asRow(data)) : null;
    },

    async claimSession(id, userId, authKeyHash, now) {
      const { data, error } = await getClient()
        .from("billing_checkout_sessions")
        .update({ status: "confirming", auth_key_hash: authKeyHash })
        .eq("id", id)
        .eq("user_id", userId)
        .eq("status", "started")
        .gt("expires_at", now.toISOString())
        .select(SESSION_COLUMNS);
      if (error) {
        // 같은 authKey가 다른 세션에 이미 쓰였다(auth_key_hash unique) → 이 세션은 잡지 못한다.
        if (isUniqueViolation(error)) return null;
        throw error;
      }
      const row = Array.isArray(data) && data.length > 0 ? asRow(data[0]) : null;
      return row ? mapSession(row) : null;
    },

    async takeOverStaleSession(id, userId, authKeyHash, staleBefore) {
      const { data, error } = await getClient()
        .from("billing_checkout_sessions")
        .update({ status: "confirming" })
        .eq("id", id)
        .eq("user_id", userId)
        .eq("status", "confirming")
        .eq("auth_key_hash", authKeyHash)
        .lt("updated_at", staleBefore.toISOString())
        .select(SESSION_COLUMNS);
      if (error) throw error;
      const row = Array.isArray(data) && data.length > 0 ? asRow(data[0]) : null;
      return row ? mapSession(row) : null;
    },

    async updateSession(id, patch) {
      const { error } = await getClient().from("billing_checkout_sessions").update(sessionPatchRow(patch)).eq("id", id);
      if (error) throw error;
    },

    async updateSessionsForOrder(orderUuid, patch) {
      const { error } = await getClient()
        .from("billing_checkout_sessions")
        .update(sessionPatchRow(patch))
        .eq("payment_order_id", orderUuid);
      if (error) throw error;
    },

    async createCardChangeSession(input) {
      const { data, error } = await getClient()
        .from("billing_checkout_sessions")
        .insert({
          user_id: input.userId,
          consent_id: null,
          kind: "card_change",
          status: "started",
          target_subscription_id: input.targetSubscriptionId,
          expires_at: input.expiresAt.toISOString(),
        })
        .select(CARD_CHANGE_SESSION_COLUMNS);
      if (error) {
        if (isUniqueViolation(error)) return { conflict: true };
        throw error;
      }
      const row = Array.isArray(data) && data.length > 0 ? asRow(data[0]) : null;
      if (!row) throw new Error("[billingCheckoutRepository] 카드 변경 세션을 만들지 못했습니다.");
      return { session: mapSession(row) };
    },
  };
}

function sessionPatchRow(patch: SessionPatch): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  if (patch.status !== undefined) row["status"] = patch.status;
  if (patch.result !== undefined) row["result"] = patch.result;
  if (patch.billingMethodId !== undefined) row["billing_method_id"] = patch.billingMethodId;
  if (patch.subscriptionId !== undefined) row["subscription_id"] = patch.subscriptionId;
  if (patch.paymentOrderId !== undefined) row["payment_order_id"] = patch.paymentOrderId;
  return row;
}

/**
 * 운영 기본 인스턴스. 1단계와 같은 이유로 **`activateBillingCheckoutDatabase()` 전에는 DB를 읽지 않는다** — `createApp()`만 쓰는
 * 테스트·스크립트에서 2단계 설정은 null(= 결제 닫힘)이고 Supabase를 부르지 않는다. server.ts가 기동 시 한 번 부른다.
 */
let databaseActive = false;
let defaultRepository: BillingCheckoutRepository | undefined;

export function activateBillingCheckoutDatabase(): void {
  databaseActive = true;
}

export function isBillingCheckoutDatabaseActive(): boolean {
  return databaseActive;
}

export function getDefaultBillingCheckoutRepository(): BillingCheckoutRepository {
  defaultRepository ??= createBillingCheckoutRepository(getSupabaseServerClient);
  return defaultRepository;
}
