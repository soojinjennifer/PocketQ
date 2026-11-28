import type { PaymentHistoryResponse, PaymentItem, PaymentItemStatus } from "shared-types";
import type { BillingOpsRepository, OrderCursor, OrderDetail } from "../../infrastructure/persistence/billingOpsRepository";
import { AppError } from "../../shared/errors/AppError";
import type { AuthenticatedUser } from "../../shared/types/auth-user";
import { kstDateOf, lastDayOf } from "./renewalRules";

/**
 * 결제내역(L1 §4.4 "결제일, 이용 기간, 금액, 상태(완료/실패/취소/환불), 영수증 링크"). 실패 주문도 보인다(DQ-10).
 * 진행 중(pending·unknown) 주문은 결과가 정해지지 않았으므로 빼고, 커서 페이지네이션(created_at desc, id desc)을 쓴다.
 * 날짜는 서버가 KST로 계산한다 — 이용 기간 마지막 날(periodLastDay)은 period_end − 1일(DN-3).
 */
export const PAYMENTS_DEFAULT_LIMIT = 20;
export const PAYMENTS_MAX_LIMIT = 50;

const LABELS: Record<PaymentItemStatus, string> = {
  paid: "결제 완료",
  failed: "결제 실패",
  canceled: "결제 취소",
  partial_canceled: "부분 환불",
  refunded: "환불",
};

function itemStatus(order: OrderDetail): PaymentItemStatus | null {
  switch (order.status) {
    case "paid":
      return "paid";
    case "failed":
      return "failed";
    case "partial_canceled":
      return "partial_canceled";
    case "canceled":
      return "refunded";
    case "duplicate":
      // 같은 기간 중복 승인(자동 전액 취소 대상). 취소가 끝나면 "결제 취소", 그 전에는 결제 완료로 보인다.
      return order.canceledAmount > 0 ? "canceled" : "paid";
    default:
      return null;
  }
}

export function toPaymentItem(order: OrderDetail): PaymentItem | null {
  const status = itemStatus(order);
  if (!status) return null;
  const paidAt = order.paidAt ?? order.createdAt;
  return {
    id: order.id,
    provider: "toss",
    kind: order.kind,
    paidAt: paidAt.toISOString(),
    paidDate: kstDateOf(paidAt),
    periodStart: order.periodStart.toISOString(),
    periodEnd: order.periodEnd.toISOString(),
    periodStartDate: kstDateOf(order.periodStart),
    periodLastDay: lastDayOf(order.periodEnd),
    amount: order.approvedAmount ?? order.amount,
    status,
    statusLabel: order.status === "duplicate" && status === "paid" ? "중복 결제(취소 예정)" : LABELS[status],
    receiptUrl: status === "failed" ? null : order.receiptUrl,
    receiptNote: null,
  };
}

function encodeCursor(order: OrderDetail): string {
  return Buffer.from(`${order.createdAt.toISOString()}|${order.id}`, "utf8").toString("base64url");
}

export function decodeCursor(raw: string | undefined): OrderCursor | null {
  if (raw === undefined || raw === "") return null;
  const decoded = Buffer.from(raw, "base64url").toString("utf8");
  const [at, id] = decoded.split("|");
  const createdAt = at ? new Date(at) : null;
  if (!createdAt || Number.isNaN(createdAt.getTime()) || !id || !/^[0-9a-f-]{36}$/i.test(id)) {
    throw new AppError("validation_error", "요청 형식이 올바르지 않습니다.", 400);
  }
  return { createdAt, id };
}

export interface PaymentHistoryService {
  list(user: AuthenticatedUser, cursor: string | undefined, limit: number | undefined): Promise<PaymentHistoryResponse>;
  recent(userId: string, count: number): Promise<PaymentItem[]>;
}

export function createPaymentHistoryService({ ops }: { ops: BillingOpsRepository }): PaymentHistoryService {
  return {
    async list(user, cursor, limit) {
      const size = Math.min(Math.max(limit ?? PAYMENTS_DEFAULT_LIMIT, 1), PAYMENTS_MAX_LIMIT);
      const orders = await ops.listOrders(user.id, decodeCursor(cursor), size + 1);
      const page = orders.slice(0, size);
      const items = page.map(toPaymentItem).filter((item): item is PaymentItem => item !== null);
      const last = page[page.length - 1];
      return { items, nextCursor: orders.length > size && last ? encodeCursor(last) : null };
    },
    async recent(userId, count) {
      const orders = await ops.listOrders(userId, null, count);
      return orders.map(toPaymentItem).filter((item): item is PaymentItem => item !== null);
    },
  };
}
