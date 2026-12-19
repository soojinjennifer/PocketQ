import type { SupabaseClient } from "@supabase/supabase-js";
import type { SubscriptionStatus } from "shared-types";
import { getSupabaseServerClient } from "../supabase/client";
import { isBillingCheckoutDatabaseActive } from "./billingCheckoutRepository";
import type { RefundStatus } from "./billingOpsRepository";

/**
 * Basic 즉시 중도해지·환불 저장소(마이그레이션 `20270203000000_basic_immediate_refund.sql`). 여러 행을 함께 바꾸는 전이는 RPC(service_role만)다.
 * 토스 취소는 이 저장소 밖(refundService)에서 한다.
 */

export interface RefundCycleRow {
  orderUuid: string;
  orderId: string;
  periodStart: Date;
  periodEnd: Date;
  paidAt: Date | null;
  /** approved_amount, 없으면 amount. */
  paidAmount: number;
  canceledAmount: number;
  firstPaidUseAt: Date | null;
}

export interface TerminationRefund {
  refundId: string;
  orderUuid: string;
  amount: number;
  status: RefundStatus;
  idempotencyKey: string;
  reason: string;
  createdAt: Date;
}

export type TerminateOutcome =
  | "created"
  | "existing"
  | "already"
  | "key_conflict"
  | "not_found"
  | "managed_by_app_store"
  | "not_cancellable"
  | "refund_in_progress"
  | "no_paid_cycle";

export interface TerminateResult {
  outcome: TerminateOutcome;
  terminationId: string | null;
  requestedAt: Date | null;
  totalAmount: number;
  basis: "full_unused" | "prorated" | null;
  remainingSeconds: number;
  cycleEnd: Date | null;
  subscriptionStatus: SubscriptionStatus | null;
  refunds: TerminationRefund[];
}

export interface FirstPaidUseResult {
  recorded: boolean;
  /** 기록 대상 회차의 끝(서버 메모리 중복 호출 억제용). 대상이 없으면 null. */
  periodEnd: Date | null;
}

export interface BasicRefundRepository {
  /** 구독의 결제 완료(paid·partial_canceled) 주문 중 now 이후에 끝나는 것(견적용). */
  listRefundCycles(subscriptionId: string, now: Date): Promise<RefundCycleRow[]>;
  /** RPC billing_user_terminate_and_refund. */
  terminateAndRefund(userId: string, now: Date, idempotencyKey: string): Promise<TerminateResult>;
  /** RPC billing_record_first_paid_use. */
  recordFirstPaidUse(userId: string, now: Date): Promise<FirstPaidUseResult>;
}

const OUTCOMES: readonly TerminateOutcome[] = [
  "created",
  "existing",
  "already",
  "key_conflict",
  "not_found",
  "managed_by_app_store",
  "not_cancellable",
  "refund_in_progress",
  "no_paid_cycle",
];
const REFUND_STATUSES: readonly RefundStatus[] = ["requested", "done", "failed", "unknown"];
const SUBSCRIPTION_STATUSES: readonly SubscriptionStatus[] = ["incomplete", "active", "cancel_scheduled", "past_due", "expired", "refunded"];
const CYCLE_COLUMNS = "id,order_id,period_start,period_end,paid_at,amount,approved_amount,canceled_amount,first_paid_use_at";

function asRow(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function toDate(value: unknown): Date | null {
  if (typeof value !== "string" || value === "") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function num(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function str(value: unknown, field: string): string {
  if (typeof value !== "string") throw new Error(`[basicRefundRepository] ${field} 값이 올바르지 않습니다.`);
  return value;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : null;
}

export function mapTerminateResult(data: unknown): TerminateResult {
  const row = asRow(data);
  const outcome = oneOf(row["outcome"], OUTCOMES);
  if (!outcome) throw new Error("[basicRefundRepository] 즉시 해지 응답이 올바르지 않습니다.");
  const refunds = Array.isArray(row["refunds"]) ? row["refunds"].map(asRow) : [];
  return {
    outcome,
    terminationId: typeof row["termination_id"] === "string" ? row["termination_id"] : null,
    requestedAt: toDate(row["requested_at"]),
    totalAmount: num(row["total_amount"]) ?? 0,
    basis: oneOf<"full_unused" | "prorated">(row["basis"], ["full_unused", "prorated"]),
    remainingSeconds: num(row["remaining_seconds"]) ?? 0,
    cycleEnd: toDate(row["cycle_end"]),
    subscriptionStatus: oneOf(row["subscription_status"], SUBSCRIPTION_STATUSES),
    refunds: refunds.map((refund) => ({
      refundId: str(refund["refund_id"], "refund_id"),
      orderUuid: str(refund["order_uuid"], "order_uuid"),
      amount: num(refund["amount"]) ?? 0,
      status: oneOf(refund["status"], REFUND_STATUSES) ?? "requested",
      idempotencyKey: str(refund["idempotency_key"], "idempotency_key"),
      reason: str(refund["reason"], "reason"),
      createdAt: toDate(refund["created_at"]) ?? new Date(0),
    })),
  };
}

export function createBasicRefundRepository(getClient: () => SupabaseClient): BasicRefundRepository {
  return {
    async listRefundCycles(subscriptionId, now) {
      const { data, error } = await getClient()
        .from("payment_orders")
        .select(CYCLE_COLUMNS)
        .eq("subscription_id", subscriptionId)
        .in("status", ["paid", "partial_canceled"])
        .gt("period_end", now.toISOString())
        .order("period_start", { ascending: true });
      if (error) throw error;
      return (Array.isArray(data) ? data : []).map((item) => {
        const row = asRow(item);
        const periodStart = toDate(row["period_start"]);
        const periodEnd = toDate(row["period_end"]);
        if (!periodStart || !periodEnd) throw new Error("[basicRefundRepository] 주문 기간이 올바르지 않습니다.");
        return {
          orderUuid: str(row["id"], "payment_orders.id"),
          orderId: str(row["order_id"], "payment_orders.order_id"),
          periodStart,
          periodEnd,
          paidAt: toDate(row["paid_at"]),
          paidAmount: num(row["approved_amount"]) ?? num(row["amount"]) ?? 0,
          canceledAmount: num(row["canceled_amount"]) ?? 0,
          firstPaidUseAt: toDate(row["first_paid_use_at"]),
        };
      });
    },

    async terminateAndRefund(userId, now, idempotencyKey) {
      const response = await getClient().rpc("billing_user_terminate_and_refund", { p_user: userId, p_now: now.toISOString(), p_idempotency_key: idempotencyKey });
      if (response.error) throw response.error;
      return mapTerminateResult(response.data as unknown);
    },

    async recordFirstPaidUse(userId, now) {
      const response = await getClient().rpc("billing_record_first_paid_use", { p_user: userId, p_now: now.toISOString() });
      if (response.error) throw response.error;
      const row = asRow(response.data as unknown);
      return { recorded: row["recorded"] === true, periodEnd: toDate(row["period_end"]) };
    },
  };
}

let defaultRepository: BasicRefundRepository | undefined;

function getDefault(): BasicRefundRepository {
  defaultRepository ??= createBasicRefundRepository(getSupabaseServerClient);
  return defaultRepository;
}

/**
 * 운영 기본 인스턴스. 첫 유료 이용 기록은 결제 DB 활성화(server.ts) 전에는 DB를 부르지 않는다 — `createApp()`만 쓰는 테스트·스크립트의
 * Supabase 호출 목록이 바뀌지 않는다. 즉시 해지·견적은 플래그가 켜졌을 때만 불린다.
 */
export const basicRefundRepository: BasicRefundRepository = {
  listRefundCycles: (...args) => getDefault().listRefundCycles(...args),
  terminateAndRefund: (...args) => getDefault().terminateAndRefund(...args),
  recordFirstPaidUse: (...args) =>
    isBillingCheckoutDatabaseActive() ? getDefault().recordFirstPaidUse(...args) : Promise.resolve({ recorded: false, periodEnd: null }),
};
