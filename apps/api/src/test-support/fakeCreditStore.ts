import { randomUUID } from "node:crypto";
import { creditExpiryAt } from "../modules/billing/credits/creditRefundRules";
import type { CreditOrderStatus } from "shared-types";
import type {
  ApplyPaidInput,
  AutoRemainderRequestResult,
  ApplyPaidResult,
  CreateCreditOrderInput,
  CreateCreditOrderResult,
  CreditOrderLots,
  CreditOrderRecord,
  CreditOrderRepository,
  CreditReconcileReport,
  CreditRefundRecord,
  OrderTransition,
  RefundApplyOutcome,
  RefundApplyResult,
  RefundRequestInput,
  RefundRequestResult,
} from "../infrastructure/persistence/creditOrderRepository";
import type { CreditGuardianHooks } from "./inMemoryBillingStore";
import { FakeCreditRepository } from "./fakeCreditRepository";

/**
 * 테스트 전용: C1 크레딧 저장소 + C2 충전 주문·환불 RPC(`20270206000000_billing_credits_c2.sql`)의 의미를 옮긴 메모리 저장소.
 * 같은 lot·잔액·원장을 공유해서 충전 → 차감(FIFO) → 환불 흐름을 끝까지 검증한다.
 * 잠금: 주문 생성(advisory)·지급·환불은 사용자 잠금 큐(`withUserLock`) 안에서, 승인 시작(CAS)은 동기적으로 한다.
 * 계정: 메모리 저장소에서 `FakeLot.userId`·`accounts` 키는 SQL `credit_accounts.id`(account_id) 역할이다 — 회원 탈퇴(`detachUser`)는
 * SQL처럼 주문의 user_id만 null로 만들고 lot·계정은 그대로 둔다. 그래서 환불의 계정은 SQL과 같이 "그 주문 lot의 계정"으로 찾는다.
 */

interface FakeRefund extends CreditRefundRecord {
  allocations: { lotId: string; kind: "paid" | "bonus"; credits: number }[];
}

const PAID_LIKE: readonly CreditOrderStatus[] = ["paid", "canceled", "partial_canceled"];

export class FakeCreditStore extends FakeCreditRepository implements CreditOrderRepository {
  refundNotice: string | null = "충전 크레딧 환불 요약(테스트)";
  readonly orders: CreditOrderRecord[] = [];
  readonly refunds: FakeRefund[] = [];
  /** 다음 호출을 실패시킨다(C2 메서드). */
  readonly orderFailures: Partial<Record<keyof CreditOrderRepository, Error>> = {};
  /** 보호자 동의 확인·사용(하네스가 `store.creditGuardianHooks`를 잇는다). 없으면 미성년 주문은 만들 수 없다. */
  guardianHooks: CreditGuardianHooks | null = null;
  /** 판매 중지(is_active = false)로 둔 충전권 id. SQL `credit_order_create`처럼 주문을 만들지 않는다. */
  readonly inactivePackIds = new Set<string>();
  /** C2 메서드별 호출 횟수. */
  readonly orderCalls: Partial<Record<keyof CreditOrderRepository, number>> = {};

  private now(): Date {
    return new Date(this.nowMs());
  }

  private enterOrder(method: keyof CreditOrderRepository): void {
    this.orderCalls[method] = (this.orderCalls[method] ?? 0) + 1;
    const failure = this.orderFailures[method];
    if (failure) {
      delete this.orderFailures[method];
      throw failure;
    }
  }

  private find(orderId: string): CreditOrderRecord | undefined {
    return this.orders.find((o) => o.orderId === orderId);
  }

  private touch(order: CreditOrderRecord, patch: Partial<CreditOrderRecord>): CreditOrderRecord {
    // SQL 트리거 credit_orders_guardian_consent_sync와 같다.
    if (order.guardianConsentId !== null && patch.status !== undefined && patch.status !== order.status) {
      if (patch.status === "failed") this.guardianHooks?.release(order.guardianConsentId, order.id);
      if (patch.status === "paid") this.guardianHooks?.consume(order.guardianConsentId, order.id);
    }
    Object.assign(order, patch, { updatedAt: this.now() });
    return { ...order };
  }

  /** 회원 탈퇴 흉내(user_id set null). */
  detachUser(userId: string): void {
    for (const order of this.orders) if (order.userId === userId) order.userId = null;
  }

  /** 테스트 헬퍼: 주문 상태·시각을 직접 바꾼다. */
  patchOrder(orderId: string, patch: Partial<CreditOrderRecord>): void {
    const order = this.find(orderId);
    if (order) Object.assign(order, patch);
  }

  orderLots(orderUuid: string) {
    return this.lots.filter((l) => l.creditOrderId === orderUuid);
  }

  override async listActivePacks() {
    return (await super.listActivePacks()).filter((p) => !this.inactivePackIds.has(p.id));
  }

  getRefundNotice(): Promise<string | null> {
    this.enterOrder("getRefundNotice");
    return Promise.resolve(this.refundNotice !== null && this.refundNotice.trim() !== "" ? this.refundNotice : null);
  }

  async createOrder(input: CreateCreditOrderInput): Promise<CreateCreditOrderResult> {
    this.enterOrder("createOrder");
    return this.withUserLock(`order:${input.userId}`, async () => {
      await this.yieldNow();
      const pack = this.packs.find((p) => p.id === input.packId && !this.inactivePackIds.has(p.id));
      if (!pack) return { outcome: "pack_not_found" };
      if (input.shownAmount !== pack.amount || input.shownCredits !== pack.credits + pack.bonusCredits) return { outcome: "conditions_changed" };
      const inflight = this.orders
        .filter((o) => o.userId === input.userId && (o.status === "confirming" || o.status === "unknown"))
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
      if (inflight) return { outcome: "in_progress", order: { ...inflight } };
      if (input.ageDeclaration === "minor_under_19" || input.guardianConsentId !== null) {
        const conditions = { userId: input.userId, packId: pack.id, amount: pack.amount, paidCredits: pack.credits, bonusCredits: pack.bonusCredits, pricingVersion: input.pricingVersion };
        if (input.guardianConsentId === null || !this.guardianHooks?.usable(input.guardianConsentId, conditions)) return { outcome: "guardian_consent_invalid" };
      }
      for (const order of this.orders) {
        if (order.userId === input.userId && order.status === "pending") this.touch(order, { status: "expired", failureCode: "SUPERSEDED" });
      }
      const now = this.now();
      const order: CreditOrderRecord = {
        id: randomUUID(),
        orderId: input.orderId,
        tossMode: input.tossMode,
        userId: input.userId,
        packId: pack.id,
        amount: pack.amount,
        paidCredits: pack.credits,
        bonusCredits: pack.bonusCredits,
        pricingVersion: input.pricingVersion,
        status: "pending",
        paymentKey: null,
        idempotencyKey: `cf_${input.orderId}`,
        refundedAmount: 0,
        failureCode: null,
        failureMessage: null,
        confirmStartedAt: null,
        paidAt: null,
        grantedAt: null,
        guardianConsentId: input.guardianConsentId,
        createdAt: now,
        updatedAt: now,
      };
      this.orders.push(order);
      return { outcome: "created", order: { ...order } };
    });
  }

  getOrder(orderId: string): Promise<CreditOrderRecord | null> {
    this.enterOrder("getOrder");
    const order = this.find(orderId);
    return Promise.resolve(order ? { ...order } : null);
  }

  getOrderByUuid(orderUuid: string): Promise<CreditOrderRecord | null> {
    this.enterOrder("getOrderByUuid");
    const order = this.orders.find((o) => o.id === orderUuid);
    return Promise.resolve(order ? { ...order } : null);
  }

  getOrderByPaymentKey(paymentKey: string): Promise<CreditOrderRecord | null> {
    this.enterOrder("getOrderByPaymentKey");
    const order = this.orders.find((o) => o.paymentKey === paymentKey);
    return Promise.resolve(order ? { ...order } : null);
  }

  findInflightOrder(userId: string): Promise<CreditOrderRecord | null> {
    this.enterOrder("findInflightOrder");
    const order = this.orders
      .filter((o) => o.userId === userId && (o.status === "confirming" || o.status === "unknown"))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
    return Promise.resolve(order ? { ...order } : null);
  }

  listUserOrders(userId: string, statuses: readonly CreditOrderStatus[], limit: number): Promise<CreditOrderRecord[]> {
    this.enterOrder("listUserOrders");
    return Promise.resolve(
      this.orders
        .filter((o) => o.userId === userId && statuses.includes(o.status))
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .slice(0, limit)
        .map((o) => ({ ...o })),
    );
  }

  beginConfirm(orderId: string): Promise<OrderTransition<"claimed" | "not_pending" | "guardian_consent_invalid">> {
    this.enterOrder("beginConfirm");
    const order = this.find(orderId);
    if (!order) return Promise.resolve({ outcome: "not_found" });
    if (order.status !== "pending") return Promise.resolve({ outcome: "not_pending", order: { ...order } });
    if (order.guardianConsentId !== null) {
      if (!this.guardianHooks?.usable(order.guardianConsentId, order)) {
        return Promise.resolve({ outcome: "guardian_consent_invalid", order: this.touch(order, { status: "failed", failureCode: "GUARDIAN_CONSENT_INVALID" }) });
      }
      this.guardianHooks.consume(order.guardianConsentId, order.id);
    }
    return Promise.resolve({ outcome: "claimed", order: this.touch(order, { status: "confirming", confirmStartedAt: this.now() }) });
  }

  async applyPaid(input: ApplyPaidInput): Promise<ApplyPaidResult> {
    this.enterOrder("applyPaid");
    const first = this.find(input.orderId);
    if (!first) return { outcome: "not_found" };
    const lockKey = first.userId ?? `orphan:${first.id}`;
    return this.withUserLock(lockKey, async (): Promise<ApplyPaidResult> => {
      await this.yieldNow();
      const order = this.find(input.orderId);
      if (!order) return { outcome: "not_found" };
      if (PAID_LIKE.includes(order.status)) return { outcome: "duplicate", order: { ...order } };
      // SQL과 같다: 지급 전 취소가 확인된 주문은 늦게 온 DONE으로도 지급하지 않는다.
      if (order.failureCode === "TOSS_CANCELED_BEFORE_GRANT" || this.refunds.some((r) => r.creditOrderId === order.id && r.kind === "auto_remainder")) {
        return { outcome: "canceled_before_grant", order: { ...order } };
      }
      if (input.totalAmount !== order.amount) return { outcome: "amount_mismatch", order: { ...order } };
      if (!order.userId) return { outcome: "user_missing", order: { ...order } };
      const previousStatus = order.status;
      // SQL과 같다: 충전 lot은 결제 승인 시각부터 1년 뒤 소멸(expires_at).
      const expiresAt = creditExpiryAt(input.approvedAt ?? this.now()).getTime();
      const granted = this.grantLocked(order.userId, order.paidCredits, order.bonusCredits, `credit_order:${order.id}`, "grant", expiresAt, order.id);
      const updated = this.touch(order, {
        status: "paid",
        paymentKey: input.paymentKey ?? order.paymentKey,
        paidAt: input.approvedAt ?? this.now(),
        grantedAt: this.now(),
        failureCode: null,
        failureMessage: null,
      });
      if (granted.outcome === "duplicate") return { outcome: "duplicate", order: updated };
      return { outcome: "paid", previousStatus, balance: granted.balance, order: updated };
    });
  }

  markFailed(orderId: string, code: string, message: string, from: readonly CreditOrderStatus[]): Promise<OrderTransition<"failed">> {
    this.enterOrder("markFailed");
    const order = this.find(orderId);
    if (!order) return Promise.resolve({ outcome: "not_found" });
    if (!from.includes(order.status) || !["pending", "confirming", "unknown"].includes(order.status)) {
      return Promise.resolve({ outcome: "unchanged", order: { ...order } });
    }
    return Promise.resolve({ outcome: "failed", order: this.touch(order, { status: "failed", failureCode: code.slice(0, 64), failureMessage: message.slice(0, 300) }) });
  }

  markUnknown(orderId: string, code: string | null): Promise<OrderTransition<"unknown">> {
    this.enterOrder("markUnknown");
    const order = this.find(orderId);
    if (!order) return Promise.resolve({ outcome: "not_found" });
    if (order.status !== "confirming") return Promise.resolve({ outcome: "unchanged", order: { ...order } });
    return Promise.resolve({ outcome: "unknown", order: this.touch(order, { status: "unknown", failureCode: code }) });
  }

  expirePending(orderId: string, olderThan: Date): Promise<OrderTransition<"expired">> {
    this.enterOrder("expirePending");
    const order = this.find(orderId);
    if (!order) return Promise.resolve({ outcome: "not_found" });
    if (order.status !== "pending" || order.createdAt.getTime() > olderThan.getTime()) return Promise.resolve({ outcome: "unchanged", order: { ...order } });
    return Promise.resolve({ outcome: "expired", order: this.touch(order, { status: "expired", failureCode: "EXPIRED" }) });
  }

  listOpenOrders(statuses: readonly CreditOrderStatus[], updatedBefore: Date, limit: number): Promise<CreditOrderRecord[]> {
    this.enterOrder("listOpenOrders");
    return Promise.resolve(
      this.orders
        .filter((o) => statuses.includes(o.status) && o.updatedAt.getTime() < updatedBefore.getTime())
        .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime())
        .slice(0, limit)
        .map((o) => ({ ...o })),
    );
  }

  listOrdersCreatedBetween(start: Date, end: Date, limit: number): Promise<CreditOrderRecord[]> {
    this.enterOrder("listOrdersCreatedBetween");
    return Promise.resolve(
      this.orders
        .filter((o) => o.createdAt.getTime() >= start.getTime() && o.createdAt.getTime() < end.getTime())
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .slice(0, limit)
        .map((o) => ({ ...o })),
    );
  }

  getOrdersByOrderIds(orderIds: readonly string[]): Promise<CreditOrderRecord[]> {
    this.enterOrder("getOrdersByOrderIds");
    return Promise.resolve(this.orders.filter((o) => orderIds.includes(o.orderId)).map((o) => ({ ...o })));
  }

  getOrderLots(orderUuid: string): Promise<CreditOrderLots> {
    this.enterOrder("getOrderLots");
    const lots = this.orderLots(orderUuid);
    const ids = new Set(lots.map((l) => l.id));
    const sum = (kind: "paid" | "bonus", field: "original" | "remaining") => lots.filter((l) => l.kind === kind).reduce((s, l) => s + l[field], 0);
    return Promise.resolve({
      paidOriginal: sum("paid", "original"),
      paidRemaining: sum("paid", "remaining"),
      bonusOriginal: sum("bonus", "original"),
      bonusRemaining: sum("bonus", "remaining"),
      holdActive: this.charges.some((c) => c.status === "held" && c.allocations.some((a) => ids.has(a.lotId))),
    });
  }

  listRefunds(orderUuid: string): Promise<CreditRefundRecord[]> {
    this.enterOrder("listRefunds");
    return Promise.resolve(this.refunds.filter((r) => r.creditOrderId === orderUuid).map((r) => ({ ...r })));
  }

  getRefundByKey(idempotencyKey: string): Promise<CreditRefundRecord | null> {
    this.enterOrder("getRefundByKey");
    const refund = this.refunds.find((r) => r.idempotencyKey === idempotencyKey);
    return Promise.resolve(refund ? { ...refund } : null);
  }

  listOpenRefunds(limit: number): Promise<CreditRefundRecord[]> {
    this.enterOrder("listOpenRefunds");
    return Promise.resolve(this.refunds.filter((r) => r.status === "requested" || r.status === "unknown").slice(0, limit).map((r) => ({ ...r })));
  }

  async requestRefund(input: RefundRequestInput): Promise<RefundRequestResult> {
    this.enterOrder("requestRefund");
    if (input.amount <= 0 || input.reclaimPaid < 0 || input.reclaimBonus < 0 || input.reason.trim() === "") {
      throw Object.assign(new Error("credit_refund_request: invalid arguments"), { code: "22023" });
    }
    const order = this.find(input.orderId);
    const existing = this.refunds.find((r) => r.idempotencyKey === input.idempotencyKey);
    if (existing) {
      if (!order || existing.creditOrderId !== order.id || existing.kind !== input.kind) return { outcome: "key_conflict" };
      return { outcome: "existing", refund: { ...existing } };
    }
    if (!order) return { outcome: "order_not_found" };
    const lots = this.orderLots(order.id);
    const owner = lots[0]?.userId;
    if (!owner) return { outcome: "order_not_refundable" };
    return this.withUserLock(owner, async (): Promise<RefundRequestResult> => {
      await this.yieldNow();
      const again = this.refunds.find((r) => r.idempotencyKey === input.idempotencyKey);
      if (again) return again.creditOrderId === order.id && again.kind === input.kind ? { outcome: "existing", refund: { ...again } } : { outcome: "key_conflict" };
      if ((order.status !== "paid" && order.status !== "partial_canceled") || !order.paymentKey) return { outcome: "order_not_refundable" };
      if (this.refunds.some((r) => r.creditOrderId === order.id && (r.status === "requested" || r.status === "unknown"))) return { outcome: "refund_in_progress" };
      const ids = new Set(lots.map((l) => l.id));
      if (this.charges.some((c) => c.status === "held" && c.allocations.some((a) => ids.has(a.lotId)))) return { outcome: "hold_active" };
      const paidRemaining = lots.filter((l) => l.kind === "paid").reduce((s, l) => s + l.remaining, 0);
      const bonusRemaining = lots.filter((l) => l.kind === "bonus").reduce((s, l) => s + l.remaining, 0);
      if (paidRemaining !== input.expectPaidRemaining || bonusRemaining !== input.expectBonusRemaining) return { outcome: "quote_changed" };
      if (input.reclaimPaid > paidRemaining || input.reclaimBonus > bonusRemaining || input.amount > order.amount - order.refundedAmount) return { outcome: "exceeds" };
      const allocations: FakeRefund["allocations"] = [];
      for (const kind of ["paid", "bonus"] as const) {
        let need = kind === "paid" ? input.reclaimPaid : input.reclaimBonus;
        for (const lot of lots.filter((l) => l.kind === kind && l.remaining > 0).sort((a, b) => a.seq - b.seq)) {
          if (need <= 0) break;
          const take = Math.min(need, lot.remaining);
          lot.remaining -= take;
          need -= take;
          allocations.push({ lotId: lot.id, kind, credits: take });
        }
      }
      const now = this.now();
      const refund: FakeRefund = {
        id: randomUUID(),
        creditOrderId: order.id,
        userId: order.userId,
        kind: input.kind,
        refundAmount: input.amount,
        reclaimedPaid: input.reclaimPaid,
        reclaimedBonus: input.reclaimBonus,
        status: "requested",
        idempotencyKey: input.idempotencyKey,
        adminUserId: input.adminUserId,
        reason: input.reason.slice(0, 200),
        requestedAt: input.requestedAt,
        tossCode: null,
        resendCount: 0,
        lastResentAt: null,
        createdAt: now,
        doneAt: null,
        allocations,
      };
      this.refunds.push(refund);
      const total = input.reclaimPaid + input.reclaimBonus;
      if (total > 0) {
        const balance = this.balanceOf(owner) - total;
        this.setBalance(owner, balance);
        this.ledger.push({
          userId: owner,
          entryType: "refund_hold",
          delta: -total,
          paidDelta: -input.reclaimPaid,
          bonusDelta: -input.reclaimBonus,
          balanceAfter: balance,
          chargeId: null,
          idempotencyKey: `refund_hold:${refund.id}`,
        });
      }
      return { outcome: "requested", refund: { ...refund } };
    });
  }

  /** SQL `credit_auto_remainder_request`와 같다: 주문 잠금(사용자 큐) 안에서 키 `cra_{orderId}` 1건, 보내기 전(requested)만 금액 갱신. */
  async requestAutoRemainder(orderId: string, amount: number, reason: string): Promise<AutoRemainderRequestResult> {
    this.enterOrder("requestAutoRemainder");
    if (amount <= 0 || reason.trim() === "") throw Object.assign(new Error("credit_auto_remainder_request: invalid arguments"), { code: "22023" });
    const order = this.find(orderId);
    if (!order) return { outcome: "order_not_found" };
    return this.withUserLock(order.userId ?? `orphan:${order.id}`, async (): Promise<AutoRemainderRequestResult> => {
      await this.yieldNow();
      if (PAID_LIKE.includes(order.status) || order.grantedAt !== null) return { outcome: "order_granted" };
      if (amount > order.amount) throw Object.assign(new Error("credit_auto_remainder_request: amount exceeds order"), { code: "22023" });
      const key = `cra_${order.orderId}`;
      const existing = this.refunds.find((r) => r.idempotencyKey === key);
      if (existing) {
        if (existing.status === "requested") existing.refundAmount = amount;
        return existing.status === "requested" ? { outcome: "requested", refund: { ...existing } } : { outcome: "existing", refund: { ...existing } };
      }
      const refund = {
        id: randomUUID(),
        creditOrderId: order.id,
        userId: order.userId,
        kind: "auto_remainder" as const,
        refundAmount: amount,
        reclaimedPaid: 0,
        reclaimedBonus: 0,
        status: "requested" as const,
        idempotencyKey: key,
        adminUserId: null,
        reason,
        requestedAt: this.now(),
        tossCode: null,
        resendCount: 0,
        lastResentAt: null,
        createdAt: this.now(),
        doneAt: null,
        allocations: [],
      };
      this.refunds.push(refund);
      return { outcome: "requested", refund: { ...refund } };
    });
  }

  async applyRefund(refundId: string, outcome: RefundApplyOutcome, tossCode: string | null): Promise<RefundApplyResult> {
    this.enterOrder("applyRefund");
    const refund = this.refunds.find((r) => r.id === refundId);
    if (!refund) return { outcome: "not_found" };
    const order = this.orders.find((o) => o.id === refund.creditOrderId);
    if (!order) return { outcome: "not_found" };
    const owner = this.orderLots(order.id)[0]?.userId ?? `orphan:${order.id}`;
    return this.withUserLock(owner, async (): Promise<RefundApplyResult> => {
      await this.yieldNow();
      if (refund.status === "done" || refund.status === "failed") return { outcome: "already", refund: { ...refund }, order: { ...order } };
      if (outcome === "unknown" || outcome === "resent") {
        refund.status = "unknown";
        refund.tossCode = tossCode ?? refund.tossCode;
        if (outcome === "resent") {
          refund.resendCount += 1;
          refund.lastResentAt = this.now();
        }
        return { outcome: "applied", refund: { ...refund }, order: { ...order } };
      }
      const total = refund.reclaimedPaid + refund.reclaimedBonus;
      if (outcome === "done") {
        if (total > 0) {
          this.ledger.push({ userId: owner, entryType: "refund", delta: 0, paidDelta: 0, bonusDelta: 0, balanceAfter: this.balanceOf(owner), chargeId: null, idempotencyKey: `refund:${refund.id}` });
        }
        if (refund.kind !== "auto_remainder") {
          const refunded = order.refundedAmount + refund.refundAmount;
          this.touch(order, { refundedAmount: refunded, status: refunded >= order.amount ? "canceled" : "partial_canceled" });
        }
        refund.status = "done";
        refund.doneAt = this.now();
        refund.tossCode = null;
      } else {
        for (const a of refund.allocations) {
          const lot = this.lots.find((l) => l.id === a.lotId);
          if (lot) lot.remaining += a.credits;
        }
        if (total > 0) {
          const balance = this.balanceOf(owner) + total;
          this.setBalance(owner, balance);
          this.ledger.push({
            userId: owner,
            entryType: "refund_release",
            delta: total,
            paidDelta: refund.reclaimedPaid,
            bonusDelta: refund.reclaimedBonus,
            balanceAfter: balance,
            chargeId: null,
            idempotencyKey: `refund_release:${refund.id}`,
          });
        }
        refund.status = "failed";
        refund.doneAt = this.now();
        refund.tossCode = tossCode ?? refund.tossCode;
      }
      return { outcome: "applied", refund: { ...refund }, order: { ...order } };
    });
  }

  reconcileReport(): Promise<CreditReconcileReport> {
    this.enterOrder("reconcileReport");
    const accounts: Record<string, unknown>[] = [];
    for (const [userId, account] of this.accounts) {
      const lots = this.lots.filter((l) => l.userId === userId).reduce((s, l) => s + l.remaining, 0);
      const ledger = this.ledger.filter((e) => e.userId === userId).reduce((s, e) => s + e.delta, 0);
      if (account.balance !== lots || account.balance !== ledger) accounts.push({ user_id: userId, balance: account.balance, lots, ledger });
    }
    const orders: Record<string, unknown>[] = [];
    for (const order of this.orders) {
      const grant = this.ledger.find((e) => e.idempotencyKey === `credit_order:${order.id}`);
      const paid = PAID_LIKE.includes(order.status);
      if ((paid && (!grant || grant.delta !== order.paidCredits + order.bonusCredits)) || (!paid && grant)) {
        orders.push({ order_id: order.orderId, status: order.status, expected: order.paidCredits + order.bonusCredits, granted: grant?.delta ?? null });
      }
    }
    const charges = this.charges
      .filter((c) => c.status === "held" && c.credits !== c.allocations.reduce((s, a) => s + a.credits, 0))
      .map((c) => ({ charge_id: c.id, credits: c.credits }));
    return Promise.resolve({ accounts, orders, charges });
  }
}
