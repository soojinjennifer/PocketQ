import type { PaymentHistoryResponse, PaymentItem, PaymentItemStatus } from "shared-types";
import type { AppleBillingRepository, AppleTransactionRecord } from "../../infrastructure/persistence/appleBillingRepository";
import type { BillingOpsRepository, OrderCursor, OrderDetail } from "../../infrastructure/persistence/billingOpsRepository";
import { AppError } from "../../shared/errors/AppError";
import type { AuthenticatedUser } from "../../shared/types/auth-user";
import { kstDateOf, lastDayOf } from "./renewalRules";

/**
 * 결제내역(L1 §4.4 "결제일, 이용 기간, 금액, 상태(완료/실패/취소/환불), 영수증 링크"). 실패 주문도 보인다(DQ-10).
 * 진행 중(pending·unknown) 주문은 결과가 정해지지 않았으므로 빼고, 커서 페이지네이션(created_at desc, id desc)을 쓴다.
 * 날짜는 서버가 KST로 계산한다 — 이용 기간 마지막 날(periodLastDay)은 period_end − 1일(DN-3).
 * 3A(A8): Apple 거래(`apple_transactions`, 정렬 키 purchase_date)를 토스 주문(정렬 키 created_at)과 하나의 (sortAt, id) 커서로 병합한다.
 * 양쪽에서 limit+1개씩 가져와 합친 뒤 자른다. 커서 형식(`base64url("<iso>|<id>")`)은 3-1과 같다(이전 커서도 그대로 받는다).
 * 결제사 충돌·샌드박스 차단으로 권한에 반영되지 않은 Apple 거래도 사용자에게는 결제 사실이므로 보여 준다.
 */
export const APPLE_RECEIPT_NOTE = "Apple 구매 내역에서 확인할 수 있어요";
export const PAYMENTS_DEFAULT_LIMIT = 20;
export const PAYMENTS_MAX_LIMIT = 50;

const LABELS: Record<PaymentItemStatus, string> = {
  paid: "완료",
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

export function toApplePaymentItem(tx: AppleTransactionRecord): PaymentItem | null {
  if (!tx.purchaseDate) return null;
  const status: PaymentItemStatus = tx.status === "refunded" ? "refunded" : tx.status === "revoked" ? "canceled" : "paid";
  const end = tx.expiresDate && tx.expiresDate.getTime() > tx.purchaseDate.getTime() ? tx.expiresDate : new Date(tx.purchaseDate.getTime() + 1);
  return {
    id: tx.id,
    provider: "apple",
    kind: "apple",
    paidAt: tx.purchaseDate.toISOString(),
    paidDate: kstDateOf(tx.purchaseDate),
    periodStart: tx.purchaseDate.toISOString(),
    periodEnd: end.toISOString(),
    periodStartDate: kstDateOf(tx.purchaseDate),
    periodLastDay: lastDayOf(end),
    amount: tx.currency === "KRW" ? tx.price : null,
    status,
    statusLabel: LABELS[status],
    receiptUrl: null,
    receiptNote: APPLE_RECEIPT_NOTE,
  };
}

interface Entry {
  sortAt: Date;
  id: string;
  item: PaymentItem | null;
}

function encodeCursor(entry: Pick<Entry, "sortAt" | "id">): string {
  return Buffer.from(`${entry.sortAt.toISOString()}|${entry.id}`, "utf8").toString("base64url");
}

function newestFirst(a: Entry, b: Entry): number {
  const diff = b.sortAt.getTime() - a.sortAt.getTime();
  if (diff !== 0) return diff;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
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

export interface PaymentHistoryDeps {
  ops: BillingOpsRepository;
  /** 3A Apple 거래 원본. 없으면 토스 주문만(3-1 동작). */
  apple?: Pick<AppleBillingRepository, "listAppleTransactions"> | null;
}

export function createPaymentHistoryService({ ops, apple = null }: PaymentHistoryDeps): PaymentHistoryService {
  async function entries(userId: string, cursor: OrderCursor | null, take: number): Promise<Entry[]> {
    const [orders, appleTxs] = await Promise.all([
      ops.listOrders(userId, cursor, take),
      apple ? apple.listAppleTransactions(userId, cursor ? { sortAt: cursor.createdAt, id: cursor.id } : null, take) : Promise.resolve([]),
    ]);
    const merged: Entry[] = [
      ...orders.map((order) => ({ sortAt: order.createdAt, id: order.id, item: toPaymentItem(order) })),
      ...appleTxs.flatMap((tx) => (tx.purchaseDate ? [{ sortAt: tx.purchaseDate, id: tx.id, item: toApplePaymentItem(tx) }] : [])),
    ];
    return merged.sort(newestFirst);
  }

  return {
    async list(user, cursor, limit) {
      const size = Math.min(Math.max(limit ?? PAYMENTS_DEFAULT_LIMIT, 1), PAYMENTS_MAX_LIMIT);
      const merged = await entries(user.id, decodeCursor(cursor), size + 1);
      const page = merged.slice(0, size);
      const items = page.map((entry) => entry.item).filter((item): item is PaymentItem => item !== null);
      const last = page[page.length - 1];
      return { items, nextCursor: merged.length > size && last ? encodeCursor(last) : null };
    },
    async recent(userId, count) {
      const merged = await entries(userId, null, count);
      return merged
        .slice(0, count)
        .map((entry) => entry.item)
        .filter((item): item is PaymentItem => item !== null);
    },
  };
}
