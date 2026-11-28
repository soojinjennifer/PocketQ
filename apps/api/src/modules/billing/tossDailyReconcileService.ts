import type { TossDailyReconcileResult } from "shared-types";
import type { BillingOpsRepository, ReconcileOrder } from "../../infrastructure/persistence/billingOpsRepository";
import type { TossClientFactory } from "../../infrastructure/payments/toss/resolveTossClient";
import { isTossPaymentNotFound, sumDoneCancels, TossApiError, type TossClient, type TossPayment, type TossTransaction } from "../../infrastructure/payments/toss/tossClient";
import { TOSS_LONG_TIMEOUT_MS, TOSS_LOOKUP_TIMEOUT_MS } from "../../infrastructure/payments/toss/tossTimeouts";
import type { CheckoutConfigResult } from "./checkoutAvailability";
import { dailyJobDue, dateFromResult } from "./dailyJobGate";
import { billingAlert, type BillingAlertKind } from "./opsAlert";
import type { PaymentSettlement } from "./paymentSettlement";

/**
 * 토스 일일 전체 대조(결제 3-2 §3, tick의 `toss_daily` 단계 — 갱신 뒤·Apple 앞). 청구·취소 요청은 하지 않는다(조회와 반영만).
 * 1. 게이트(`dailyJobGate`): KST 04:30 이후, 마지막 성공 20시간+, 마지막 시도 30분+, lease `billing_toss_daily`(600초), 예산 min(150초, tick 남은 시간).
 * 2. 창: 전일 KST 하루. 마지막으로 끝까지 본 시각(coveredUntil)에서 1시간 겹치게 시작하고, 밀렸으면 최대 7일까지 하루 단위로 나눠 본다.
 * 3. `/v1/transactions`(limit 1000, startingAfter 커서, 받은 건수 < limit이면 끝, 최대 20페이지)로 **대상만** 찾는다.
 *    429는 바로 멈추고 partial, INVALID_TRANSACTION_KEY는 그 창을 1회 처음부터 다시 읽는다. 예산을 넘기면 partial(30분 뒤 이어서).
 * 4. 판정은 개별 결제 조회(`GET /v1/payments/orders/{orderId}`)로만 한다(위험 R4) — 실행당 최대 60건, 700ms 간격.
 *    대상: 토스 거래에 취소가 보이는 주문, DB에 취소 금액이 있는 주문, DB와 토스의 상태·금액이 다른 주문(진행 중 환불이 있는 주문은 취소 비교 생략).
 * 5. 판정표(계획 §3): toss_unknown_order / 복구(applyPaid) / paid_without_toss / amount_mismatch / 외부 취소 반영(billing_sync_external_cancel,
 *    external_cancel_detected·refund_landed_late) / cancel_amount_mismatch / refund_ledger_mismatch.
 * 6. 보고서(`billing_reconcile_reports`)를 매번 저장하고 `[billing-reconcile-daily]` 로그를 불일치 0건이어도 남긴다.
 *    해결되지 않은 불일치가 1건 이상이면 daily_reconcile_mismatch, partial이 3번 연속이면 daily_reconcile_incomplete.
 */

export const TOSS_DAILY_LEASE = "billing_toss_daily";
const LEASE_TTL_SECONDS = 600;
export const TOSS_DAILY_STEP_BUDGET_MS = 150_000;
export const TOSS_DAILY_PAGE_LIMIT = 1000;
export const TOSS_DAILY_MAX_PAGES = 20;
export const TOSS_DAILY_MAX_LOOKUPS = 60;
export const TOSS_DAILY_LOOKUP_SPACING_MS = 700;
const DAY_MS = 24 * 60 * 60 * 1000;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const OVERLAP_MS = 60 * 60 * 1000;
const MAX_WINDOW_MS = 7 * DAY_MS;
export const TOSS_DAILY_DB_ORDER_LIMIT = 2000;
const INCOMPLETE_STREAK_ALERT = 3;
const DETAILS_LIMIT = 50;
const PAID_LIKE = new Set(["paid", "partial_canceled", "canceled", "duplicate"]);
const TOSS_APPROVED = new Set(["DONE", "CANCELED", "PARTIAL_CANCELED"]);

export interface TossDailyReconcileDeps {
  ops: BillingOpsRepository;
  settlement: PaymentSettlement;
  tossFactory: TossClientFactory;
  config: CheckoutConfigResult;
  clock: () => Date;
  holder: () => string;
  /** 경과 시간(예산) 측정. 기본 Date.now. */
  nowMs?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** 창 안 DB 주문 조회 상한(테스트 주입). 기본 2000 — 꽉 차면 partial + 알림(잘린 채 끝내지 않는다). */
  dbOrderLimit?: number;
}

export interface TossDailyReconcileService {
  /** budgetMs: tick이 남겨 준 시간. 150초보다 작으면 그만큼만 쓴다. 실행 조건이 아니면 null. */
  run(options?: { budgetMs?: number }): Promise<TossDailyReconcileResult | null>;
}

interface Mismatch {
  kind: BillingAlertKind;
  orderId: string | null;
  code?: string;
}

/** KST 벽시계 문자열 `yyyy-MM-dd'T'HH:mm:ss`(토스 거래 조회 형식). */
export function kstWall(date: Date): string {
  return new Date(date.getTime() + KST_OFFSET_MS).toISOString().slice(0, 19);
}

export function kstMidnight(date: Date): Date {
  const kst = new Date(date.getTime() + KST_OFFSET_MS);
  return new Date(Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate()) - KST_OFFSET_MS);
}

function kstDate(date: Date): string {
  return new Date(date.getTime() + KST_OFFSET_MS).toISOString().slice(0, 10);
}

export function createTossDailyReconcileService(deps: TossDailyReconcileDeps): TossDailyReconcileService {
  const { ops, settlement, tossFactory, config, clock, holder } = deps;
  const nowMs = deps.nowMs ?? (() => Date.now());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const dbOrderLimit = deps.dbOrderLimit ?? TOSS_DAILY_DB_ORDER_LIMIT;

  type ChunkResult = { ok: true; transactions: TossTransaction[] } | { ok: false; reason: "budget" | "rate_limited" | "page_limit" | "error"; code?: string };

  async function fetchChunk(toss: TossClient, start: Date, end: Date, deadline: number): Promise<ChunkResult> {
    let transactions: TossTransaction[] = [];
    let cursor: string | undefined;
    let pages = 0;
    let restarted = false;
    for (;;) {
      if (pages >= TOSS_DAILY_MAX_PAGES) return { ok: false, reason: "page_limit" };
      if (nowMs() + TOSS_LONG_TIMEOUT_MS > deadline) return { ok: false, reason: "budget" };
      let batch: TossTransaction[];
      try {
        batch = await toss.listTransactions({
          startDate: kstWall(start),
          endDate: kstWall(end),
          ...(cursor ? { startingAfter: cursor } : {}),
          limit: TOSS_DAILY_PAGE_LIMIT,
        });
      } catch (error) {
        if (error instanceof TossApiError && error.status === 429) return { ok: false, reason: "rate_limited" };
        if (error instanceof TossApiError && error.code === "INVALID_TRANSACTION_KEY" && !restarted) {
          // 페이징 키가 무효 → 그 창을 처음부터 1회만 다시 읽는다.
          restarted = true;
          transactions = [];
          cursor = undefined;
          pages = 0;
          continue;
        }
        return { ok: false, reason: "error", code: error instanceof TossApiError ? error.code : error instanceof Error ? error.name : "unknown" };
      }
      pages += 1;
      transactions.push(...batch);
      if (batch.length < TOSS_DAILY_PAGE_LIMIT) return { ok: true, transactions };
      const last = batch.at(-1)?.transactionKey;
      if (!last) return { ok: false, reason: "error", code: "NO_CURSOR" };
      cursor = last;
    }
  }

  function needsLookup(order: ReconcileOrder, txs: readonly TossTransaction[]): boolean {
    const paidLike = PAID_LIKE.has(order.status);
    const tossApproved = txs.some((tx) => tx.status !== null && TOSS_APPROVED.has(tx.status));
    const tossCancel = txs.some((tx) => tx.status === "CANCELED" || tx.status === "PARTIAL_CANCELED");
    if (tossCancel || order.canceledAmount > 0) return true;
    if (paidLike !== tossApproved) return true;
    if (txs.length > 0 && !tossCancel) {
      const expected = order.approvedAmount ?? order.amount;
      const approvedSum = txs.filter((tx) => tx.status === "DONE").reduce((sum, tx) => sum + (tx.amount ?? 0), 0);
      if (approvedSum !== expected) return true;
    }
    return false;
  }

  async function compare(
    toss: TossClient,
    window: { start: Date; end: Date },
    transactions: TossTransaction[],
    deadline: number,
    checkedAfter: Date,
  ): Promise<{ ordersCompared: number; mismatches: Mismatch[]; autoFixed: number; complete: boolean }> {
    const mismatches: Mismatch[] = [];
    let autoFixed = 0;
    let complete = true;
    const byOrder = new Map<string, TossTransaction[]>();
    for (const tx of transactions) {
      if (!tx.orderId?.startsWith("pq_")) continue;
      const list = byOrder.get(tx.orderId) ?? [];
      list.push(tx);
      byOrder.set(tx.orderId, list);
    }
    const dbOrders = new Map<string, ReconcileOrder>();
    const windowOrders = await ops.listOrdersCreatedBetween(window.start, window.end, dbOrderLimit);
    for (const order of windowOrders) dbOrders.set(order.orderId, order);
    if (windowOrders.length >= dbOrderLimit) {
      // 상한에 걸려 창의 주문을 다 못 읽었을 수 있다 — 끝까지 본 것으로 치지 않는다(partial, coveredUntil 고정) + 알림.
      complete = false;
      billingAlert("daily_reconcile_incomplete", { code: "db_order_limit", detail: `창 안 DB 주문이 상한(${dbOrderLimit}건)에 도달 — 창을 줄이거나 상한 조정 필요` });
    }
    const missing = [...byOrder.keys()].filter((id) => !dbOrders.has(id));
    for (const order of await ops.getOrdersByOrderIds(missing)) dbOrders.set(order.orderId, order);
    for (const orderId of missing) {
      if (!dbOrders.has(orderId)) mismatches.push({ kind: "toss_unknown_order", orderId });
    }

    const candidates = [...dbOrders.values()]
      .filter((order) => needsLookup(order, byOrder.get(order.orderId) ?? []))
      // 이 창이 닫힌 뒤 앞선(partial) 실행이 이미 본 주문은 건너뛴다.
      .filter((order) => !order.lastFullCheckAt || order.lastFullCheckAt.getTime() < checkedAfter.getTime())
      .sort((a, b) => (a.lastFullCheckAt?.getTime() ?? 0) - (b.lastFullCheckAt?.getTime() ?? 0));
    if (candidates.length > TOSS_DAILY_MAX_LOOKUPS) complete = false;
    const refunds = await ops.listRefundsForOrders(candidates.slice(0, TOSS_DAILY_MAX_LOOKUPS).map((o) => o.id));

    for (const [index, order] of candidates.slice(0, TOSS_DAILY_MAX_LOOKUPS).entries()) {
      if (nowMs() + TOSS_LOOKUP_TIMEOUT_MS > deadline) {
        complete = false;
        break;
      }
      if (index > 0) await sleep(TOSS_DAILY_LOOKUP_SPACING_MS);
      let payment: TossPayment | null;
      try {
        payment = await toss.getPaymentByOrderId(order.orderId);
      } catch (error) {
        if (isTossPaymentNotFound(error)) payment = null;
        else if (error instanceof TossApiError && error.status === 429) {
          complete = false;
          break;
        } else {
          complete = false;
          console.error(`[billing-reconcile-daily] 결제 조회 실패(order ${order.orderId})`, error instanceof TossApiError ? error.code : error instanceof Error ? error.name : "unknown");
          continue;
        }
      }
      const paidLike = PAID_LIKE.has(order.status);
      const approved = payment?.status !== undefined && payment.status !== null && TOSS_APPROVED.has(payment.status);
      if (!payment || !approved) {
        if (paidLike) mismatches.push({ kind: "paid_without_toss", orderId: order.orderId, code: payment?.status ?? "NOT_FOUND" });
      } else if (!paidLike) {
        // DB pending·unknown·failed인데 토스는 승인 → 기존 복구 경로(billing_recover_paid_order).
        const outcome = await settlement.applyPaid(order, payment, null);
        if (outcome.type === "paid") autoFixed += 1;
        else {
          billingAlert("paid_unapplied", { orderId: order.orderId, code: outcome.orderStatus });
          mismatches.push({ kind: "paid_unapplied", orderId: order.orderId, code: outcome.orderStatus ?? "unknown" });
        }
      } else {
        if (payment.totalAmount !== null && payment.totalAmount !== (order.approvedAmount ?? order.amount)) {
          mismatches.push({ kind: "amount_mismatch", orderId: order.orderId });
        }
        const mine = refunds.filter((r) => r.orderUuid === order.id);
        if (!mine.some((r) => r.status === "requested" || r.status === "unknown")) {
          const tossCanceled = sumDoneCancels(payment.cancels);
          const ledger = mine.filter((r) => r.status === "done").reduce((sum, r) => sum + r.amount, 0);
          if (tossCanceled > order.canceledAmount) {
            const cancels = (payment.cancels ?? [])
              .filter((c) => (c.cancelStatus === null || c.cancelStatus === "DONE") && c.transactionKey && c.cancelAmount)
              .map((c) => ({ transactionKey: c.transactionKey ?? "", amount: c.cancelAmount ?? 0, canceledAt: c.canceledAt }));
            const synced = await ops.syncExternalCancel(order.id, cancels);
            if (synced.applied) {
              autoFixed += 1;
              if (synced.lateMatched > 0) billingAlert("refund_landed_late", { orderId: order.orderId, detail: `늦게 반영된 환불 ${synced.lateMatched}건을 done으로 맞춤(권한 조정은 수동 확인)` });
              if (synced.externalCreated > 0) billingAlert("external_cancel_detected", { orderId: order.orderId, detail: `토스 외부 취소 ${synced.externalCreated}건 반영(주문만, 구독 불변)` });
            } else if (synced.reason !== "in_progress") {
              mismatches.push({ kind: "cancel_amount_mismatch", orderId: order.orderId, code: synced.reason ?? "not_applied" });
            }
          } else if (tossCanceled < order.canceledAmount) {
            mismatches.push({ kind: "cancel_amount_mismatch", orderId: order.orderId, code: "toss_less" });
          } else if (order.canceledAmount !== ledger) {
            mismatches.push({ kind: "refund_ledger_mismatch", orderId: order.orderId });
          }
        }
      }
      await ops.touchOrderFullCheck(order.id, clock());
    }
    for (const mismatch of mismatches) {
      if (mismatch.kind !== "paid_unapplied") billingAlert(mismatch.kind, { orderId: mismatch.orderId, ...(mismatch.code ? { code: mismatch.code } : {}) });
    }
    return { ordersCompared: dbOrders.size, mismatches, autoFixed, complete };
  }

  return {
    async run(options = {}) {
      if (!config.ok) return null;
      const now = clock();
      const lease = await ops.getLease(TOSS_DAILY_LEASE);
      const gate = dailyJobDue(lease, now, { startHourKst: 4, startMinuteKst: 30, intervalMs: 20 * 60 * 60 * 1000, retrySpacingMs: 30 * 60 * 1000 });
      if (!gate.due) return null;
      const me = holder();
      if (!(await ops.tryAcquireLease(TOSS_DAILY_LEASE, me, LEASE_TTL_SECONDS))) return null;

      const deadline = nowMs() + Math.min(TOSS_DAILY_STEP_BUDGET_MS, options.budgetMs ?? TOSS_DAILY_STEP_BUDGET_MS);
      const windowEnd = kstMidnight(now);
      const coveredUntil = dateFromResult(lease?.lastResult?.["coveredUntil"]);
      const previousStreak = typeof lease?.lastResult?.["partialStreak"] === "number" ? lease.lastResult["partialStreak"] : 0;
      let windowStart = coveredUntil ? new Date(coveredUntil.getTime() - OVERLAP_MS) : new Date(windowEnd.getTime() - DAY_MS);
      if (windowStart.getTime() < windowEnd.getTime() - MAX_WINDOW_MS) windowStart = new Date(windowEnd.getTime() - MAX_WINDOW_MS);
      if (windowStart.getTime() >= windowEnd.getTime()) windowStart = new Date(windowEnd.getTime() - OVERLAP_MS);

      let partial = false;
      let failure: string | null = null;
      let newCovered = coveredUntil;
      let result: TossDailyReconcileResult = {
        windowStart: windowStart.toISOString(),
        windowEnd: windowEnd.toISOString(),
        tossTransactions: 0,
        ordersCompared: 0,
        mismatches: 0,
        autoFixed: 0,
        partial: false,
      };
      try {
        const toss = tossFactory(config.config);
        const transactions: TossTransaction[] = [];
        let fetchedEnd = windowStart;
        for (let start = windowStart; start.getTime() < windowEnd.getTime(); ) {
          const end = new Date(Math.min(start.getTime() + DAY_MS, windowEnd.getTime()));
          const chunk = await fetchChunk(toss, start, end, deadline);
          if (!chunk.ok) {
            partial = true;
            console.warn(`[billing-reconcile-daily] 거래 조회 중단(${chunk.reason}${chunk.code ? ` ${chunk.code}` : ""}) — 30분 뒤 이어서 합니다`);
            break;
          }
          transactions.push(...chunk.transactions);
          fetchedEnd = end;
          start = end;
        }
        let mismatches: Mismatch[] = [];
        if (fetchedEnd.getTime() > windowStart.getTime()) {
          const compared = await compare(toss, { start: windowStart, end: fetchedEnd }, transactions, deadline, windowEnd);
          mismatches = compared.mismatches;
          result = { ...result, windowEnd: fetchedEnd.toISOString(), tossTransactions: transactions.length, ordersCompared: compared.ordersCompared, mismatches: mismatches.length, autoFixed: compared.autoFixed };
          if (compared.complete) newCovered = fetchedEnd;
          else partial = true;
        }
        result.partial = partial;
        // 로그·불일치 알림은 저장 전에 남긴다 — 보고서 저장이 실패해도 결과가 로그에 있다(3-2 QA LOW).
        console.info(`[billing-reconcile-daily] ${JSON.stringify(result)}`);
        if (result.mismatches > 0) billingAlert("daily_reconcile_mismatch", { code: String(result.mismatches), detail: `일일 대조 불일치 ${result.mismatches}건(${kstDate(now)})` });
        try {
          await ops.saveReconcileReport({
          runDate: kstDate(now),
          windowStart,
          windowEnd: fetchedEnd,
          tossTransactions: result.tossTransactions,
          ordersCompared: result.ordersCompared,
          mismatches: result.mismatches,
          autoFixed: result.autoFixed,
          partial,
          details: mismatches.slice(0, DETAILS_LIMIT).map((m) => ({ kind: m.kind, orderId: m.orderId, ...(m.code ? { code: m.code } : {}) })),
          });
        } catch (error) {
          billingAlert("daily_reconcile_report_failed", { detail: `보고서 저장 실패: ${error instanceof Error ? error.message : "unknown"}` });
        }
        return result;
      } catch (error) {
        failure = error instanceof Error ? error.message : "unknown";
        partial = true;
        billingAlert("job_failed", { detail: `toss_daily: ${failure}` });
        return { ...result, partial: true };
      } finally {
        const streak = partial ? previousStreak + 1 : 0;
        if (partial && streak >= INCOMPLETE_STREAK_ALERT) billingAlert("daily_reconcile_incomplete", { code: String(streak), detail: `일일 대조가 ${streak}번 연속 끝까지 못 봄` });
        try {
          await ops.releaseLease(TOSS_DAILY_LEASE, me, {
            succeededAt: !partial ? now.toISOString() : (gate.lastSucceededAt?.toISOString() ?? null),
            coveredUntil: newCovered ? newCovered.toISOString() : null,
            partialStreak: streak,
            error: failure,
          });
        } catch (error) {
          billingAlert("job_failed", { detail: `toss_daily lease 해제 실패(TTL ${LEASE_TTL_SECONDS}초 뒤 자동 해제): ${error instanceof Error ? error.message : "unknown"}` });
        }
      }
    },
  };
}
