import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import type { CreditOrderStatus, CreditRefundKind } from "shared-types";
import { getSupabaseServerClient } from "../supabase/client";
import { isMissingSchemaError } from "./billingRepository";
import { isMissingFunctionError } from "./creditRepository";

/**
 * 선불 크레딧 충전 주문·환불 저장소(C2, `supabase/migrations/20270206000000_billing_credits_c2.sql`).
 * 상태를 바꾸는 일은 모두 plpgsql RPC 한 번으로 한다(잠금 순서: 계정 → 주문 → 환불 → 차감 → lot). 조회는 service_role select.
 *
 * - 테이블·컬럼이 없으면(C2 SQL 적용 전): 설정 읽기(`getRefundNotice`)는 null(= 충전 결제 닫힘), 목록 조회는 빈 값.
 *   그 밖의 오류와 RPC 오류는 던진다 — 서비스가 응답·알림으로 흡수한다.
 * - `activateCreditDatabase()`(server.ts) 전에는 기본 인스턴스가 Supabase를 부르지 않는다(createApp만 쓰는 테스트·스크립트).
 */

export interface CreditOrderRecord {
  id: string;
  orderId: string;
  tossMode: "test" | "live";
  userId: string | null;
  packId: string;
  amount: number;
  paidCredits: number;
  bonusCredits: number;
  pricingVersion: string;
  status: CreditOrderStatus;
  paymentKey: string | null;
  idempotencyKey: string;
  refundedAmount: number;
  failureCode: string | null;
  failureMessage: string | null;
  confirmStartedAt: Date | null;
  paidAt: Date | null;
  grantedAt: Date | null;
  /** 만 19세 미만 주문에 쓴 보호자 동의(guardian_consents.id). 성인은 null. */
  guardianConsentId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type CreditRefundStatus = "requested" | "done" | "failed" | "unknown";

/** credit_refunds.kind. 관리자 API 종류(CreditRefundKind) + 서버 전용 `auto_remainder`(지급 전 일부 취소된 결제의 남은 금액 자동 취소). */
export type CreditRefundRowKind = CreditRefundKind | "auto_remainder";

export interface CreditRefundRecord {
  id: string;
  creditOrderId: string;
  userId: string | null;
  kind: CreditRefundRowKind;
  refundAmount: number;
  reclaimedPaid: number;
  reclaimedBonus: number;
  status: CreditRefundStatus;
  idempotencyKey: string;
  adminUserId: string | null;
  reason: string;
  requestedAt: Date;
  tossCode: string | null;
  resendCount: number;
  lastResentAt: Date | null;
  createdAt: Date;
  doneAt: Date | null;
}

/** 그 주문 lot의 지급량·남은 양과 진행 중 차감 예약 여부(환불 견적용). */
export interface CreditOrderLots {
  paidOriginal: number;
  paidRemaining: number;
  bonusOriginal: number;
  bonusRemaining: number;
  /** 그 주문 lot을 쓴 held 차감이 있는지. */
  holdActive: boolean;
}

export interface CreateCreditOrderInput {
  userId: string;
  packId: string;
  orderId: string;
  tossMode: "test" | "live";
  pricingVersion: string;
  termsVersion: string;
  refundPolicyVersion: string;
  shownAmount: number;
  shownCredits: number;
  shownCreditsPerProblem: number;
  ageDeclaration: "adult_19_plus" | "minor_under_19" | null;
  guardianConsentId: string | null;
  consentedAt: Date;
}

export type CreateCreditOrderResult =
  | { outcome: "created"; order: CreditOrderRecord }
  | { outcome: "in_progress"; order: CreditOrderRecord }
  | { outcome: "pack_not_found" }
  | { outcome: "conditions_changed" }
  /** 보호자 동의가 없거나 이 조건에 쓸 수 없다(철회·기간 지남·이미 씀·조건 다름). */
  | { outcome: "guardian_consent_invalid" };

export type OrderTransition<T extends string> = { outcome: T | "unchanged"; order: CreditOrderRecord } | { outcome: "not_found" };

export interface ApplyPaidInput {
  orderId: string;
  paymentKey: string | null;
  totalAmount: number | null;
  approvedAt: Date | null;
  raw: Record<string, unknown> | null;
}

export type ApplyPaidResult =
  | { outcome: "paid"; previousStatus: CreditOrderStatus; balance: number; order: CreditOrderRecord }
  | { outcome: "duplicate" | "amount_mismatch" | "user_missing"; order: CreditOrderRecord }
  /** 지급 전 취소가 확인된 주문(TOSS_CANCELED_BEFORE_GRANT 또는 auto_remainder 기록) — 늦은 DONE으로도 지급하지 않는다. */
  | { outcome: "canceled_before_grant"; order: CreditOrderRecord }
  | { outcome: "not_found" };

export interface RefundRequestInput {
  orderId: string;
  kind: CreditRefundKind;
  amount: number;
  reclaimPaid: number;
  reclaimBonus: number;
  expectPaidRemaining: number;
  expectBonusRemaining: number;
  requestedAt: Date;
  idempotencyKey: string;
  reason: string;
  adminUserId: string | null;
}

/** requested = 아직 보내지 않음(금액은 이번 값으로 갱신됨), existing = 이미 보냈거나 끝남(금액 고정). */
export type AutoRemainderRequestResult =
  | { outcome: "requested"; refund: CreditRefundRecord }
  | { outcome: "existing"; refund: CreditRefundRecord }
  | { outcome: "order_not_found" }
  | { outcome: "order_granted" };

export type RefundRequestResult =
  | { outcome: "requested" | "existing"; refund: CreditRefundRecord }
  | { outcome: "key_conflict" | "order_not_found" | "order_not_refundable" | "refund_in_progress" | "hold_active" | "quote_changed" | "exceeds" };

export type RefundApplyOutcome = "done" | "failed" | "unknown" | "resent";

export type RefundApplyResult = { outcome: "applied" | "already"; refund: CreditRefundRecord; order: CreditOrderRecord } | { outcome: "not_found" };

export interface CreditReconcileReport {
  accounts: Record<string, unknown>[];
  orders: Record<string, unknown>[];
  charges: Record<string, unknown>[];
}

export interface CreditOrderRepository {
  /** billing_settings.credit_refund_notice. 비었거나 컬럼이 없으면 null(충전 결제 닫힘). 조회 실패는 던진다. */
  getRefundNotice(): Promise<string | null>;
  createOrder(input: CreateCreditOrderInput): Promise<CreateCreditOrderResult>;
  getOrder(orderId: string): Promise<CreditOrderRecord | null>;
  getOrderByPaymentKey(paymentKey: string): Promise<CreditOrderRecord | null>;
  /** 이 회원의 승인 중(confirming·unknown) 주문(가장 최근). */
  findInflightOrder(userId: string): Promise<CreditOrderRecord | null>;
  /** 이 회원의 주문 중 status가 statuses인 것(오래된 것부터, 최대 limit). 탈퇴 때 결제창이 열린 pending 주문을 닫는 데 쓴다. */
  listUserOrders(userId: string, statuses: readonly CreditOrderStatus[], limit: number): Promise<CreditOrderRecord[]>;
  /** pending → confirming(하나만). paymentKey는 저장하지 않는다(apply_paid가 토스 응답 값으로 저장). */
  /** 만 19세 미만 주문이면 같은 트랜잭션에서 보호자 동의를 다시 확인하고 쓴다. guardian_consent_invalid면 주문은 failed로 닫혔고 토스를 부르면 안 된다. */
  beginConfirm(orderId: string): Promise<OrderTransition<"claimed" | "not_pending" | "guardian_consent_invalid">>;
  applyPaid(input: ApplyPaidInput): Promise<ApplyPaidResult>;
  markFailed(orderId: string, code: string, message: string, from: readonly CreditOrderStatus[]): Promise<OrderTransition<"failed">>;
  markUnknown(orderId: string, code: string | null): Promise<OrderTransition<"unknown">>;
  expirePending(orderId: string, olderThan: Date): Promise<OrderTransition<"expired">>;
  /** 정리할 주문: status가 statuses이고 updated_at < updatedBefore. 오래된 것부터. */
  listOpenOrders(statuses: readonly CreditOrderStatus[], updatedBefore: Date, limit: number): Promise<CreditOrderRecord[]>;
  listOrdersCreatedBetween(start: Date, end: Date, limit: number): Promise<CreditOrderRecord[]>;
  getOrdersByOrderIds(orderIds: readonly string[]): Promise<CreditOrderRecord[]>;
  getOrderLots(orderUuid: string): Promise<CreditOrderLots>;
  listRefunds(orderUuid: string): Promise<CreditRefundRecord[]>;
  getRefundByKey(idempotencyKey: string): Promise<CreditRefundRecord | null>;
  /** 미확정(requested·unknown) 환불, 오래된 것부터. */
  listOpenRefunds(limit: number): Promise<CreditRefundRecord[]>;
  getOrderByUuid(orderUuid: string): Promise<CreditOrderRecord | null>;
  requestRefund(input: RefundRequestInput): Promise<RefundRequestResult>;
  /** 남은 금액 자동 취소 기록(키 `cra_{orderId}`, 주문당 1건). 지급된 주문은 order_granted. */
  requestAutoRemainder(orderId: string, amount: number, reason: string): Promise<AutoRemainderRequestResult>;
  applyRefund(refundId: string, outcome: RefundApplyOutcome, tossCode: string | null): Promise<RefundApplyResult>;
  reconcileReport(): Promise<CreditReconcileReport>;
}

const ORDER_STATUSES: ReadonlySet<string> = new Set(["pending", "confirming", "paid", "failed", "unknown", "expired", "canceled", "partial_canceled"]);
const REFUND_STATUSES: ReadonlySet<string> = new Set(["requested", "done", "failed", "unknown"]);
const REFUND_KINDS: ReadonlySet<string> = new Set(["withdrawal_7d", "paid_balance", "claim", "auto_remainder"]);

function asRow(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function str(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function int(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) ? value : 0;
}

function date(value: unknown): Date | null {
  if (typeof value !== "string" || value === "") return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function required(value: string | null, field: string): string {
  if (value === null) throw new Error(`credit_orders 응답에 ${field}가 없습니다`);
  return value;
}

export function mapCreditOrder(raw: unknown): CreditOrderRecord {
  const row = asRow(raw);
  const status = str(row["status"]);
  if (!status || !ORDER_STATUSES.has(status)) throw new Error("credit_orders.status 형식이 올바르지 않습니다");
  const created = date(row["created_at"]);
  if (!created) throw new Error("credit_orders.created_at이 없습니다");
  return {
    id: required(str(row["id"]), "id"),
    orderId: required(str(row["order_id"]), "order_id"),
    tossMode: row["toss_mode"] === "live" ? "live" : "test",
    userId: str(row["user_id"]),
    packId: required(str(row["pack_id"]), "pack_id"),
    amount: int(row["amount"]),
    paidCredits: int(row["paid_credits"]),
    bonusCredits: int(row["bonus_credits"]),
    pricingVersion: str(row["pricing_version"]) ?? "",
    status: status as CreditOrderStatus,
    paymentKey: str(row["payment_key"]),
    idempotencyKey: str(row["idempotency_key"]) ?? "",
    refundedAmount: int(row["refunded_amount"]),
    failureCode: str(row["failure_code"]),
    failureMessage: str(row["failure_message"]),
    confirmStartedAt: date(row["confirm_started_at"]),
    paidAt: date(row["paid_at"]),
    grantedAt: date(row["granted_at"]),
    guardianConsentId: str(row["guardian_consent_id"]),
    createdAt: created,
    updatedAt: date(row["updated_at"]) ?? created,
  };
}

export function mapCreditRefund(raw: unknown): CreditRefundRecord {
  const row = asRow(raw);
  const status = str(row["status"]);
  const kind = str(row["kind"]);
  if (!status || !REFUND_STATUSES.has(status) || !kind || !REFUND_KINDS.has(kind)) throw new Error("credit_refunds 형식이 올바르지 않습니다");
  const created = date(row["created_at"]);
  return {
    id: required(str(row["id"]), "id"),
    creditOrderId: required(str(row["credit_order_id"]), "credit_order_id"),
    userId: str(row["user_id"]),
    kind: kind as CreditRefundRowKind,
    refundAmount: int(row["refund_amount"]),
    reclaimedPaid: int(row["reclaimed_paid"]),
    reclaimedBonus: int(row["reclaimed_bonus"]),
    status: status as CreditRefundStatus,
    idempotencyKey: str(row["idempotency_key"]) ?? "",
    adminUserId: str(row["admin_user_id"]),
    reason: str(row["reason"]) ?? "",
    requestedAt: date(row["requested_at"]) ?? created ?? new Date(0),
    tossCode: str(row["toss_code"]),
    resendCount: int(row["resend_count"]),
    lastResentAt: date(row["last_resent_at"]),
    createdAt: created ?? new Date(0),
    doneAt: date(row["done_at"]),
  };
}

function transition<T extends string>(data: unknown, allowed: readonly T[]): OrderTransition<T> {
  const row = asRow(data);
  const outcome = row["outcome"];
  if (outcome === "not_found") return { outcome: "not_found" };
  if (outcome === "unchanged" || (typeof outcome === "string" && (allowed as readonly string[]).includes(outcome))) {
    return { outcome: outcome as T | "unchanged", order: mapCreditOrder(row["order"]) };
  }
  throw new Error("credit_order RPC 응답 형식이 올바르지 않습니다");
}

const ORDER_COLUMNS =
  "id,order_id,toss_mode,user_id,pack_id,amount,paid_credits,bonus_credits,pricing_version,status,payment_key,idempotency_key,refunded_amount,failure_code,failure_message,confirm_started_at,paid_at,granted_at,guardian_consent_id,created_at,updated_at";
const REFUND_COLUMNS =
  "id,credit_order_id,user_id,kind,refund_amount,reclaimed_paid,reclaimed_bonus,status,idempotency_key,admin_user_id,reason,requested_at,toss_code,resend_count,last_resent_at,created_at,done_at";

export function createCreditOrderRepository(getClient: () => SupabaseClient): CreditOrderRepository {
  async function rpc(name: string, args: Record<string, unknown>): Promise<unknown> {
    const response = await getClient().rpc(name, args);
    if (response.error) throw response.error;
    return response.data as unknown;
  }

  async function selectOrders(build: (q: ReturnType<ReturnType<SupabaseClient["from"]>["select"]>) => PromiseLike<{ data: unknown; error: PostgrestError | null }>): Promise<CreditOrderRecord[]> {
    const { data, error } = await build(getClient().from("credit_orders").select(ORDER_COLUMNS));
    if (error) {
      if (isMissingSchemaError(error)) return [];
      throw error;
    }
    return (Array.isArray(data) ? (data as unknown[]) : []).map(mapCreditOrder);
  }

  async function selectRefunds(build: (q: ReturnType<ReturnType<SupabaseClient["from"]>["select"]>) => PromiseLike<{ data: unknown; error: PostgrestError | null }>): Promise<CreditRefundRecord[]> {
    const { data, error } = await build(getClient().from("credit_refunds").select(REFUND_COLUMNS));
    if (error) {
      if (isMissingSchemaError(error)) return [];
      throw error;
    }
    return (Array.isArray(data) ? (data as unknown[]) : []).map(mapCreditRefund);
  }

  return {
    async getRefundNotice() {
      const { data, error } = await getClient().from("billing_settings").select("credit_refund_notice").eq("id", true).maybeSingle();
      if (error) {
        if (isMissingSchemaError(error)) return null;
        throw error;
      }
      const notice = data ? str(asRow(data)["credit_refund_notice"]) : null;
      return notice !== null && notice.trim() !== "" ? notice : null;
    },

    async createOrder(input) {
      const row = asRow(
        await rpc("credit_order_create", {
          p_user: input.userId,
          p_pack_id: input.packId,
          p_order_id: input.orderId,
          p_toss_mode: input.tossMode,
          p_pricing_version: input.pricingVersion,
          p_terms_version: input.termsVersion,
          p_refund_policy_version: input.refundPolicyVersion,
          p_shown_amount: input.shownAmount,
          p_shown_credits: input.shownCredits,
          p_shown_credits_per_problem: input.shownCreditsPerProblem,
          p_age_declaration: input.ageDeclaration,
          p_guardian_consent_id: input.guardianConsentId,
          p_consented_at: input.consentedAt.toISOString(),
        }),
      );
      const outcome = row["outcome"];
      if (outcome === "pack_not_found") return { outcome };
      if (outcome === "conditions_changed") return { outcome };
      if (outcome === "guardian_consent_invalid") return { outcome };
      if (outcome === "created" || outcome === "in_progress") return { outcome, order: mapCreditOrder(row["order"]) };
      throw new Error("credit_order_create 응답 형식이 올바르지 않습니다");
    },

    async getOrder(orderId) {
      return (await selectOrders((q) => q.eq("order_id", orderId).limit(1)))[0] ?? null;
    },

    async getOrderByUuid(orderUuid) {
      return (await selectOrders((q) => q.eq("id", orderUuid).limit(1)))[0] ?? null;
    },

    async getOrderByPaymentKey(paymentKey) {
      return (await selectOrders((q) => q.eq("payment_key", paymentKey).limit(1)))[0] ?? null;
    },

    async findInflightOrder(userId) {
      return (await selectOrders((q) => q.eq("user_id", userId).in("status", ["confirming", "unknown"]).order("created_at", { ascending: false }).limit(1)))[0] ?? null;
    },

    async listUserOrders(userId, statuses, limit) {
      return selectOrders((q) => q.eq("user_id", userId).in("status", [...statuses]).order("created_at", { ascending: true }).limit(limit));
    },

    async beginConfirm(orderId) {
      return transition(await rpc("credit_order_begin_confirm", { p_order_id: orderId }), ["claimed", "not_pending", "guardian_consent_invalid"] as const);
    },

    async applyPaid(input) {
      const row = asRow(
        await rpc("credit_order_apply_paid", {
          p_order_id: input.orderId,
          p_payment_key: input.paymentKey,
          p_total_amount: input.totalAmount,
          p_approved_at: input.approvedAt ? input.approvedAt.toISOString() : null,
          p_raw: input.raw,
        }),
      );
      const outcome = row["outcome"];
      if (outcome === "not_found") return { outcome };
      const order = mapCreditOrder(row["order"]);
      if (outcome === "paid") {
        const previous = str(row["previous_status"]);
        return { outcome, previousStatus: (previous && ORDER_STATUSES.has(previous) ? previous : "pending") as CreditOrderStatus, balance: int(row["balance"]), order };
      }
      if (outcome === "duplicate" || outcome === "amount_mismatch" || outcome === "user_missing") return { outcome, order };
      if (outcome === "canceled_before_grant") return { outcome, order };
      throw new Error("credit_order_apply_paid 응답 형식이 올바르지 않습니다");
    },

    async markFailed(orderId, code, message, from) {
      return transition(
        await rpc("credit_order_mark_failed", { p_order_id: orderId, p_code: code, p_message: message, p_from: [...from], p_raw: null }),
        ["failed"] as const,
      );
    },

    async markUnknown(orderId, code) {
      return transition(await rpc("credit_order_mark_unknown", { p_order_id: orderId, p_code: code }), ["unknown"] as const);
    },

    async expirePending(orderId, olderThan) {
      return transition(await rpc("credit_order_expire_pending", { p_order_id: orderId, p_older_than: olderThan.toISOString() }), ["expired"] as const);
    },

    async listOpenOrders(statuses, updatedBefore, limit) {
      return selectOrders((q) => q.in("status", [...statuses]).lt("updated_at", updatedBefore.toISOString()).order("updated_at", { ascending: true }).limit(limit));
    },

    async listOrdersCreatedBetween(start, end, limit) {
      return selectOrders((q) => q.gte("created_at", start.toISOString()).lt("created_at", end.toISOString()).order("created_at", { ascending: true }).limit(limit));
    },

    async getOrdersByOrderIds(orderIds) {
      if (orderIds.length === 0) return [];
      return selectOrders((q) => q.in("order_id", [...orderIds]));
    },

    async getOrderLots(orderUuid) {
      const { data, error } = await getClient().from("credit_lots").select("id,account_id,kind,original_credits,remaining_credits").eq("credit_order_id", orderUuid);
      if (error) {
        if (isMissingSchemaError(error)) return { paidOriginal: 0, paidRemaining: 0, bonusOriginal: 0, bonusRemaining: 0, holdActive: false };
        throw error;
      }
      const lots = (Array.isArray(data) ? (data as unknown[]) : []).map(asRow);
      const sum = (kind: string, field: string) => lots.filter((l) => l["kind"] === kind).reduce((s, l) => s + int(l[field]), 0);
      const lotIds = new Set(lots.map((l) => str(l["id"])).filter((id): id is string => id !== null));
      const accountId = str(lots[0]?.["account_id"]);
      let holdActive = false;
      if (accountId && lotIds.size > 0) {
        const held = await getClient().from("credit_charges").select("lot_allocations").eq("account_id", accountId).eq("status", "held");
        if (held.error) throw held.error;
        for (const charge of Array.isArray(held.data) ? (held.data as unknown[]) : []) {
          const allocations = asRow(charge)["lot_allocations"];
          if (Array.isArray(allocations) && allocations.some((a: unknown) => lotIds.has(str(asRow(a)["lot_id"]) ?? ""))) {
            holdActive = true;
            break;
          }
        }
      }
      return {
        paidOriginal: sum("paid", "original_credits"),
        paidRemaining: sum("paid", "remaining_credits"),
        bonusOriginal: sum("bonus", "original_credits"),
        bonusRemaining: sum("bonus", "remaining_credits"),
        holdActive,
      };
    },

    async listRefunds(orderUuid) {
      return selectRefunds((q) => q.eq("credit_order_id", orderUuid).order("created_at", { ascending: true }));
    },

    async getRefundByKey(idempotencyKey) {
      return (await selectRefunds((q) => q.eq("idempotency_key", idempotencyKey).limit(1)))[0] ?? null;
    },

    async listOpenRefunds(limit) {
      return selectRefunds((q) => q.in("status", ["requested", "unknown"]).order("created_at", { ascending: true }).limit(limit));
    },

    async requestRefund(input) {
      const row = asRow(
        await rpc("credit_refund_request", {
          p_order_id: input.orderId,
          p_kind: input.kind,
          p_amount: input.amount,
          p_reclaim_paid: input.reclaimPaid,
          p_reclaim_bonus: input.reclaimBonus,
          p_expect_paid_remaining: input.expectPaidRemaining,
          p_expect_bonus_remaining: input.expectBonusRemaining,
          p_requested_at: input.requestedAt.toISOString(),
          p_idempotency_key: input.idempotencyKey,
          p_reason: input.reason,
          p_admin: input.adminUserId,
        }),
      );
      const outcome = row["outcome"];
      if (outcome === "requested" || outcome === "existing") return { outcome, refund: mapCreditRefund(row["refund"]) };
      if (
        outcome === "key_conflict" ||
        outcome === "order_not_found" ||
        outcome === "order_not_refundable" ||
        outcome === "refund_in_progress" ||
        outcome === "hold_active" ||
        outcome === "quote_changed" ||
        outcome === "exceeds"
      ) {
        return { outcome };
      }
      throw new Error("credit_refund_request 응답 형식이 올바르지 않습니다");
    },

    async requestAutoRemainder(orderId, amount, reason) {
      const row = asRow(await rpc("credit_auto_remainder_request", { p_order_id: orderId, p_amount: amount, p_reason: reason }));
      const outcome = row["outcome"];
      if (outcome === "requested") return { outcome, refund: mapCreditRefund(row["refund"]) };
      if (outcome === "existing") return { outcome, refund: mapCreditRefund(row["refund"]) };
      if (outcome === "order_not_found") return { outcome };
      if (outcome === "order_granted") return { outcome };
      throw new Error("credit_auto_remainder_request 응답 형식이 올바르지 않습니다");
    },

    async applyRefund(refundId, outcome, tossCode) {
      const row = asRow(await rpc("credit_refund_apply", { p_refund_id: refundId, p_outcome: outcome, p_toss_code: tossCode }));
      const result = row["outcome"];
      if (result === "not_found") return { outcome: "not_found" };
      if (result === "applied" || result === "already") return { outcome: result, refund: mapCreditRefund(row["refund"]), order: mapCreditOrder(row["order"]) };
      throw new Error("credit_refund_apply 응답 형식이 올바르지 않습니다");
    },

    async reconcileReport() {
      try {
        const row = asRow(await rpc("credit_reconcile_report", {}));
        const list = (value: unknown) => (Array.isArray(value) ? (value as unknown[]).map(asRow) : []);
        return { accounts: list(row["accounts"]), orders: list(row["orders"]), charges: list(row["charges"]) };
      } catch (error) {
        if (isMissingFunctionError(error) || isMissingSchemaError(error)) return { accounts: [], orders: [], charges: [] };
        throw error;
      }
    },
  };
}

let databaseActive = false;
let defaultRepository: CreditOrderRepository | undefined;

/** server.ts가 기동 시 부른다(`activateCreditDatabase`와 함께). */
export function activateCreditOrderDatabase(): void {
  databaseActive = true;
}

export function isCreditOrderDatabaseActive(): boolean {
  return databaseActive;
}

function getDefault(): CreditOrderRepository {
  defaultRepository ??= createCreditOrderRepository(getSupabaseServerClient);
  return defaultRepository;
}

function inactive(method: string): Promise<never> {
  return Promise.reject(new Error(`creditOrderRepository.${method}: 크레딧 DB가 활성화되지 않았습니다`));
}

/**
 * 운영 기본 인스턴스. DB 활성화 전에는 읽기는 빈 값(= 충전 결제 닫힘), 쓰기는 거부한다.
 */
export const creditOrderRepository: CreditOrderRepository = {
  getRefundNotice: () => (databaseActive ? getDefault().getRefundNotice() : Promise.resolve(null)),
  createOrder: (input) => (databaseActive ? getDefault().createOrder(input) : inactive("createOrder")),
  getOrder: (orderId) => (databaseActive ? getDefault().getOrder(orderId) : Promise.resolve(null)),
  getOrderByUuid: (id) => (databaseActive ? getDefault().getOrderByUuid(id) : Promise.resolve(null)),
  getOrderByPaymentKey: (key) => (databaseActive ? getDefault().getOrderByPaymentKey(key) : Promise.resolve(null)),
  findInflightOrder: (userId) => (databaseActive ? getDefault().findInflightOrder(userId) : Promise.resolve(null)),
  listUserOrders: (userId, statuses, limit) => (databaseActive ? getDefault().listUserOrders(userId, statuses, limit) : Promise.resolve([])),
  beginConfirm: (orderId) => (databaseActive ? getDefault().beginConfirm(orderId) : inactive("beginConfirm")),
  applyPaid: (input) => (databaseActive ? getDefault().applyPaid(input) : inactive("applyPaid")),
  markFailed: (orderId, code, message, from) => (databaseActive ? getDefault().markFailed(orderId, code, message, from) : inactive("markFailed")),
  markUnknown: (orderId, code) => (databaseActive ? getDefault().markUnknown(orderId, code) : inactive("markUnknown")),
  expirePending: (orderId, olderThan) => (databaseActive ? getDefault().expirePending(orderId, olderThan) : inactive("expirePending")),
  listOpenOrders: (statuses, before, limit) => (databaseActive ? getDefault().listOpenOrders(statuses, before, limit) : Promise.resolve([])),
  listOrdersCreatedBetween: (start, end, limit) => (databaseActive ? getDefault().listOrdersCreatedBetween(start, end, limit) : Promise.resolve([])),
  getOrdersByOrderIds: (ids) => (databaseActive ? getDefault().getOrdersByOrderIds(ids) : Promise.resolve([])),
  getOrderLots: (id) =>
    databaseActive ? getDefault().getOrderLots(id) : Promise.resolve({ paidOriginal: 0, paidRemaining: 0, bonusOriginal: 0, bonusRemaining: 0, holdActive: false }),
  listRefunds: (id) => (databaseActive ? getDefault().listRefunds(id) : Promise.resolve([])),
  getRefundByKey: (key) => (databaseActive ? getDefault().getRefundByKey(key) : Promise.resolve(null)),
  listOpenRefunds: (limit) => (databaseActive ? getDefault().listOpenRefunds(limit) : Promise.resolve([])),
  requestRefund: (input) => (databaseActive ? getDefault().requestRefund(input) : inactive("requestRefund")),
  requestAutoRemainder: (orderId, amount, reason) => (databaseActive ? getDefault().requestAutoRemainder(orderId, amount, reason) : inactive("requestAutoRemainder")),
  applyRefund: (id, outcome, code) => (databaseActive ? getDefault().applyRefund(id, outcome, code) : inactive("applyRefund")),
  reconcileReport: () => (databaseActive ? getDefault().reconcileReport() : Promise.resolve({ accounts: [], orders: [], charges: [] })),
};
