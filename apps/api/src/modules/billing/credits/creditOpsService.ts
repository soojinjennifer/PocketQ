import type { CreditOpsTickResult } from "shared-types";
import type { BillingOpsRepository } from "../../../infrastructure/persistence/billingOpsRepository";
import type { CreditOrderRecord, CreditOrderRepository } from "../../../infrastructure/persistence/creditOrderRepository";
import { TossApiError, type TossTransaction } from "../../../infrastructure/payments/toss/tossClient";
import type { TossPaymentClient, TossPaymentClientFactory } from "../../../infrastructure/payments/toss/tossPaymentClient";
import { dailyJobDue, dateFromResult } from "../dailyJobGate";
import { billingAlert } from "../opsAlert";
import { kstMidnight, kstWall } from "../tossDailyReconcileService";
import type { CreditAdminService } from "./creditAdminService";
import type { CreditPaymentConfigResult } from "./creditPaymentConfig";
import { CREDIT_STALE_CONFIRMING_MS, isPaidLike, isTossCaptured, type CreditSettlement } from "./creditSettlement";

/**
 * 충전 주문 정기 정리·일일 대조(C2, docs/API_SPEC.md "정기 작업·대조", 계획 bill12b §5).
 *
 * tick 단계(`credit_orders`, 토스 일반결제 키가 있을 때만):
 * 1. confirming(2분 넘게 멈춤)·unknown → orderId 조회로만 확정(다시 승인하지 않는다). 조회 실패는 다음 tick.
 * 2. pending 30분 경과 → 조회해 승인돼 있으면 지급, 결제 없음이면 expired.
 * 3. 미확정 충전 환불 재전송(같은 Idempotency-Key, 생성 뒤 14일 안).
 * 4. 일일 대조(KST 05:00 이후, 20시간 간격, lease `billing_credit_daily`): 전일 KST `cr_` 거래 ↔ credit_orders(상태·금액·취소).
 *    한 번에 최대 30건 조회 — 남으면 partial로 끝내고 커서(lease 결과)로 30분 뒤 이어 본다. 주문 키 모드가 지금 키와 다르면 건너뛰고 알림만.
 *    + 원장 정합성(`credit_reconcile_report`). 불일치는 `[billing-alert]`. 보고서 테이블(billing_reconcile_reports)에는 저장하지 않고
 *    `[credit-reconcile-daily]` 로그만 남긴다(결정 필요: 충전 대조 보고서 저장 여부).
 */

export const CREDIT_PENDING_EXPIRE_MS = 30 * 60 * 1000;
export const CREDIT_DAILY_LEASE = "billing_credit_daily";
const LEASE_TTL_SECONDS = 600;
const DAY_MS = 24 * 60 * 60 * 1000;
const OPEN_ORDER_LIMIT = 50;
const OPEN_REFUND_LIMIT = 20;
const PAGE_LIMIT = 1000;
const MAX_PAGES = 10;
const MAX_LOOKUPS = 30;

export interface CreditOpsDeps {
  orders: CreditOrderRepository;
  ops: Pick<BillingOpsRepository, "getLease" | "tryAcquireLease" | "releaseLease">;
  settlement: CreditSettlement;
  admin: Pick<CreditAdminService, "retryOpenRefunds">;
  paymentConfig: CreditPaymentConfigResult;
  paymentFactory: TossPaymentClientFactory;
  clock: () => Date;
  holder: () => string;
  nowMs?: () => number;
}

export interface CreditOpsService {
  /** tick 단계. 일반결제 키가 없으면 null(할 일 없음 — 충전 주문도 없다). */
  tick(options?: { budgetMs?: number }): Promise<CreditOpsTickResult | null>;
}

export function createCreditOpsService(deps: CreditOpsDeps): CreditOpsService {
  const { orders, ops, settlement, admin, paymentConfig, paymentFactory, clock, holder } = deps;
  const nowMs = deps.nowMs ?? (() => Date.now());

  async function resolveOpen(toss: TossPaymentClient, deadline: number): Promise<{ resolved: number; expired: number }> {
    const now = clock();
    let resolved = 0;
    let expired = 0;
    const stale = await orders.listOpenOrders(["confirming", "unknown"], new Date(now.getTime() - CREDIT_STALE_CONFIRMING_MS), OPEN_ORDER_LIMIT);
    for (const order of stale) {
      if (nowMs() >= deadline) break;
      let current: CreditOrderRecord = order;
      if (order.status === "confirming") {
        const marked = await orders.markUnknown(order.orderId, "STALE_CONFIRMING");
        if (marked.outcome === "not_found") continue;
        current = marked.order;
      }
      const result = await settlement.lookup(toss, current);
      if (result.type !== "unresolved") resolved += 1;
    }
    const pending = await orders.listOpenOrders(["pending"], new Date(now.getTime() - CREDIT_PENDING_EXPIRE_MS), OPEN_ORDER_LIMIT);
    for (const order of pending) {
      if (nowMs() >= deadline) break;
      if (order.createdAt.getTime() > now.getTime() - CREDIT_PENDING_EXPIRE_MS) continue;
      // pending인데 토스가 승인했을 수 있다(우리 confirm 전에 응답이 끊긴 경우는 없지만, 결제창 이중 열기 등 — 조회로 확인).
      const result = await settlement.lookup(toss, order);
      if (result.type === "paid") resolved += 1;
      else if (result.type === "failed") expired += 1;
    }
    return { resolved, expired };
  }

  async function fetchTransactions(toss: TossPaymentClient, start: Date, end: Date): Promise<{ ok: boolean; transactions: TossTransaction[] }> {
    const transactions: TossTransaction[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      let batch: TossTransaction[];
      try {
        batch = await toss.listTransactions({ startDate: kstWall(start), endDate: kstWall(end), ...(cursor ? { startingAfter: cursor } : {}), limit: PAGE_LIMIT });
      } catch (error) {
        console.warn(`[credit-reconcile-daily] 거래 조회 실패(${error instanceof TossApiError ? error.code : "network"})`);
        return { ok: false, transactions };
      }
      transactions.push(...batch);
      if (batch.length < PAGE_LIMIT) return { ok: true, transactions };
      cursor = batch[batch.length - 1]?.transactionKey ?? undefined;
      if (!cursor) return { ok: false, transactions };
    }
    return { ok: false, transactions };
  }

  async function daily(toss: TossPaymentClient, deadline: number): Promise<CreditOpsTickResult["daily"]> {
    const now = clock();
    const lease = await ops.getLease(CREDIT_DAILY_LEASE);
    const gate = dailyJobDue(lease, now, { startHourKst: 5, intervalMs: 20 * 60 * 60 * 1000, retrySpacingMs: 30 * 60 * 1000 });
    if (!gate.due) return null;
    const me = holder();
    if (!(await ops.tryAcquireLease(CREDIT_DAILY_LEASE, me, LEASE_TTL_SECONDS))) return null;
    const windowEnd = kstMidnight(now);
    const windowStart = new Date(windowEnd.getTime() - DAY_MS);
    let partial = false;
    let failure: string | null = null;
    let nextIndex: number | null = null;
    const result = { transactions: 0, ordersCompared: 0, mismatches: 0, autoFixed: 0, ledgerMismatches: 0, partial: false };
    try {
      const fetched = await fetchTransactions(toss, windowStart, windowEnd);
      if (!fetched.ok) partial = true;
      const credit = fetched.transactions.filter((t) => t.orderId?.startsWith("cr_"));
      result.transactions = credit.length;
      const byOrder = new Map<string, TossTransaction[]>();
      for (const t of credit) if (t.orderId) byOrder.set(t.orderId, [...(byOrder.get(t.orderId) ?? []), t]);
      const dbOrders = await orders.listOrdersCreatedBetween(windowStart, windowEnd, 2000);
      const known = new Map(dbOrders.map((o) => [o.orderId, o]));
      for (const missing of await orders.getOrdersByOrderIds([...byOrder.keys()].filter((id) => !known.has(id)))) known.set(missing.orderId, missing);
      // 비교 대상: 토스 거래가 있는 주문 + 창 안 DB 주문 중 지급된 것. 정렬해 두고, 조회 상한(30건)·예산에 걸리면 다음 위치를
      // lease 결과(cursorWindowEnd·cursorIndex)에 남겨 30분 뒤 같은 창의 그다음부터 이어 본다(코드 리뷰 2026-12-20 — 앞 30건만 반복 방지).
      const targets = [...new Set<string>([...byOrder.keys(), ...dbOrders.filter((o) => isPaidLike(o)).map((o) => o.orderId)])].sort();
      const sameWindow = lease?.lastResult?.["cursorWindowEnd"] === windowEnd.toISOString();
      const saved = lease?.lastResult?.["cursorIndex"];
      const startIndex = sameWindow && typeof saved === "number" && saved > 0 && saved < targets.length ? saved : 0;
      nextIndex = null;
      let lookups = 0;
      for (let index = startIndex; index < targets.length; index += 1) {
        const orderId = targets[index];
        if (orderId === undefined) break;
        if (nowMs() >= deadline || lookups >= MAX_LOOKUPS) {
          partial = true;
          nextIndex = index;
          break;
        }
        result.ordersCompared += 1;
        const order = known.get(orderId);
        if (!order) {
          result.mismatches += 1;
          billingAlert("toss_unknown_order", { orderId, detail: "토스에 있는 충전 거래가 credit_orders에 없음" });
          continue;
        }
        if (!settlement.modeMatches(order, "credit_daily")) continue;
        lookups += 1;
        let payment;
        try {
          payment = await toss.getPaymentByOrderId(orderId);
        } catch (error) {
          if (error instanceof TossApiError && error.status === 404) {
            if (isPaidLike(order)) {
              result.mismatches += 1;
              billingAlert("paid_without_toss", { orderId, detail: "지급된 충전 주문의 토스 결제가 없음" });
            }
            continue;
          }
          partial = true;
          continue;
        }
        const approved = isTossCaptured(payment);
        // 지급 전 주문: settlement가 DONE이면 지급, 이미 취소(CANCELED·PARTIAL_CANCELED)면 지급하지 않고 실패 + critical 알림.
        if (approved && !isPaidLike(order)) {
          const settled = await settlement.applyPayment(order, payment, toss);
          if (settled.type === "paid") result.autoFixed += 1;
          else result.mismatches += 1;
          continue;
        }
        if (!approved && isPaidLike(order)) {
          result.mismatches += 1;
          billingAlert("paid_without_toss", { orderId, code: payment.status ?? "unknown", detail: "지급된 충전 주문이 토스에서 승인 상태가 아님" });
          continue;
        }
        if (approved && payment.totalAmount !== order.amount) {
          result.mismatches += 1;
          billingAlert("amount_mismatch", { orderId, code: "credit_amount" });
          continue;
        }
        if (approved && !(await settlement.syncCancels(order, payment))) result.mismatches += 1;
      }
      const report = await orders.reconcileReport();
      result.ledgerMismatches = report.accounts.length + report.orders.length + report.charges.length;
      if (result.ledgerMismatches > 0) {
        billingAlert("credit_ledger_mismatch", {
          code: `${report.accounts.length}/${report.orders.length}/${report.charges.length}`,
          detail: "크레딧 원장 정합성 불일치(계정/주문/차감) — credit_reconcile_report 확인",
        });
      }
      result.partial = partial;
      console.info(`[credit-reconcile-daily] ${JSON.stringify({ windowStart: windowStart.toISOString(), windowEnd: windowEnd.toISOString(), ...result })}`);
      if (result.mismatches > 0) billingAlert("daily_reconcile_mismatch", { code: String(result.mismatches), detail: `충전 일일 대조 불일치 ${result.mismatches}건` });
      return result;
    } catch (error) {
      failure = error instanceof Error ? error.message : "unknown";
      partial = true;
      billingAlert("job_failed", { detail: `credit_daily: ${failure}` });
      return { ...result, partial: true };
    } finally {
      try {
        await ops.releaseLease(CREDIT_DAILY_LEASE, me, {
          succeededAt: !partial ? now.toISOString() : (gate.lastSucceededAt?.toISOString() ?? dateFromResult(lease?.lastResult?.["succeededAt"])?.toISOString() ?? null),
          cursorWindowEnd: nextIndex !== null ? windowEnd.toISOString() : null,
          cursorIndex: nextIndex,
          error: failure,
        });
      } catch (error) {
        billingAlert("job_failed", { detail: `credit_daily lease 해제 실패: ${error instanceof Error ? error.message : "unknown"}` });
      }
    }
  }

  return {
    async tick(options = {}) {
      if (!paymentConfig.ok) return null;
      const deadline = nowMs() + (options.budgetMs ?? 60_000);
      const toss = paymentFactory(paymentConfig.config.secretKey);
      const { resolved, expired } = await resolveOpen(toss, deadline);
      const refundsRetried = await admin.retryOpenRefunds(OPEN_REFUND_LIMIT);
      const dailyResult = nowMs() < deadline ? await daily(toss, deadline) : null;
      return { resolved, expired, refundsRetried, daily: dailyResult };
    },
  };
}
