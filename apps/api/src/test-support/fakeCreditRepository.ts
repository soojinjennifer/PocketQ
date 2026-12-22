import { randomUUID } from "node:crypto";
import type {
  CreditAccountBalance,
  CreditAdminAdjustInput,
  CreditAdminAdjustOutcome,
  CreditBalanceDetail,
  CreditCommitOutcome,
  CreditGrantInput,
  CreditGrantOutcome,
  CreditHoldInput,
  CreditHoldOutcome,
  CreditLedgerCursor,
  CreditLedgerRow,
  CreditPackRecord,
  CreditReleaseOutcome,
  CreditRepository,
} from "../infrastructure/persistence/creditRepository";
import { DEFAULT_CREDIT_SETTINGS, type CreditSettings } from "../modules/billing/credits/creditSettings";

/**
 * 테스트 전용: `credit_*` RPC(`supabase/migrations/20270126000000_billing_credits.sql`)의 의미를 그대로 옮긴 메모리 저장소.
 *
 * SQL과 맞춘 점:
 * - 사용자별 잠금(`credit_accounts ... for update`)을 비동기 큐로 흉내 낸다. 잠금 안에서도 읽기와 쓰기 사이에 일부러 양보(await)해서,
 *   잠금이 없으면 실제로 경합이 일어나게 한다(`lockless: true`로 잠금을 끄면 동시 예약 테스트가 잔액 음수를 잡아낸다).
 * - 잔액 음수 = check 제약 위반 → 예외(트랜잭션 롤백처럼 바뀐 값이 없다). 위반 시도는 `constraintViolations`에 센다.
 * - 차감 순서(C2 FIFO, 20270206000000_billing_credits_c2.sql의 credit_hold): 충전 거래(지급 1회 = txn) 오래된 순서,
 *   한 거래 안에서는 유상 → 그 거래 보너스.
 * - 같은 사용자·같은 키의 held/committed는 하나(부분 고유 인덱스).
 * - commit은 차감 행만 본다(잔액 불변), release는 held만 되돌린다.
 */

export interface FakeLot {
  id: string;
  userId: string;
  kind: "paid" | "bonus";
  original: number;
  remaining: number;
  expiresAt: number | null;
  seq: number;
  /** 지급 1회(같은 grant·같은 충전 주문)의 순번. 한 거래의 유상·보너스 lot은 같은 값이다. */
  txn: number;
  /** 충전 주문 lot이면 credit_orders.id(C2). */
  creditOrderId: string | null;
}

export interface FakeCharge {
  id: string;
  userId: string;
  chargeKey: string;
  problemId: string;
  route: string;
  credits: number;
  status: "held" | "committed" | "released";
  allocations: { lotId: string; kind: "paid" | "bonus"; credits: number }[];
  chatCount: number;
  holdExpiresAt: number;
  releaseReason: string | null;
}

export interface FakeLedgerEntry {
  userId: string;
  entryType: "grant" | "hold" | "commit" | "release" | "admin_grant" | "admin_revoke" | "refund_hold" | "refund" | "refund_release" | "expire";
  delta: number;
  paidDelta: number;
  bonusDelta: number;
  balanceAfter: number;
  chargeId: string | null;
  idempotencyKey: string;
  /** 기록 시각(ms). 원장 배열이 push할 때 채운다. */
  createdAtMs?: number;
  /** 행 id. 원장 배열이 push할 때 채운다. */
  id?: string;
}

/** push할 때 기록 시각과 id를 붙이는 원장 배열(사용 내역 조회용). filter·map 결과는 보통 배열이다. */
class StampedLedger extends Array<FakeLedgerEntry> {
  static override get [Symbol.species](): ArrayConstructor {
    return Array;
  }
  private seq = 0;
  constructor(private readonly now: () => number) {
    super();
  }
  override push(...entries: FakeLedgerEntry[]): number {
    for (const entry of entries) {
      entry.createdAtMs ??= this.now();
      entry.id ??= `ledger-${String(++this.seq).padStart(8, "0")}`;
    }
    return super.push(...entries);
  }
}

type Method = keyof CreditRepository;

export class FakeCreditRepository implements CreditRepository {
  settings: CreditSettings = { ...DEFAULT_CREDIT_SETTINGS };
  readonly accounts = new Map<string, { balance: number }>();
  readonly lots: FakeLot[] = [];
  readonly charges: FakeCharge[] = [];
  readonly ledger: FakeLedgerEntry[] = new StampedLedger(() => this.nowMs());
  readonly precall = new Map<string, number>();
  readonly sourceProblemIds = new Map<string, string>();
  packs: CreditPackRecord[] = [
    { id: "credit_10000", name: "충전권 10,000원", amount: 10000, credits: 100, bonusCredits: 0, appleProductId: null, sortOrder: 1 },
    { id: "credit_30000", name: "충전권 30,000원", amount: 30000, credits: 300, bonusCredits: 20, appleProductId: null, sortOrder: 2 },
    { id: "credit_50000", name: "충전권 50,000원", amount: 50000, credits: 500, bonusCredits: 50, appleProductId: null, sortOrder: 3 },
  ];
  /** 메서드별 호출 횟수(차감 경로 DB 호출 0 확인용). */
  readonly calls: Partial<Record<Method, number>> = {};
  /** 다음 호출을 실패시킨다(RPC 오류 흉내). */
  readonly failures: Partial<Record<Method, Error>> = {};
  constraintViolations = 0;
  minBalanceSeen = 0;
  lockless = false;
  nowMs: () => number = () => Date.now();
  private seq = 0;
  private txnSeq = 0;
  private readonly locks = new Map<string, Promise<void>>();

  reset(): void {
    this.settings = { ...DEFAULT_CREDIT_SETTINGS };
    this.accounts.clear();
    this.lots.length = 0;
    this.charges.length = 0;
    this.ledger.length = 0;
    this.precall.clear();
    this.sourceProblemIds.clear();
    for (const key of Object.keys(this.calls) as Method[]) delete this.calls[key];
    for (const key of Object.keys(this.failures) as Method[]) delete this.failures[key];
    this.constraintViolations = 0;
    this.minBalanceSeen = 0;
    this.lockless = false;
    this.nowMs = () => Date.now();
    this.locks.clear();
  }

  /** 지금까지 불린 메서드 총 횟수. */
  totalCalls(): number {
    return Object.values(this.calls).reduce((sum, n) => sum + (n ?? 0), 0);
  }

  committedCharges(userId?: string): FakeCharge[] {
    return this.charges.filter((c) => c.status === "committed" && (userId === undefined || c.userId === userId));
  }

  balanceOf(userId: string): number {
    return this.accounts.get(userId)?.balance ?? 0;
  }

  protected enter(method: Method): void {
    this.calls[method] = (this.calls[method] ?? 0) + 1;
    const failure = this.failures[method];
    if (failure) {
      delete this.failures[method];
      throw failure;
    }
  }

  /** `select ... for update` 흉내: 같은 사용자의 작업을 한 줄로 세운다. */
  protected async withUserLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
    if (this.lockless) return fn();
    const previous = this.locks.get(userId) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => current);
    this.locks.set(userId, chained);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(userId) === chained) this.locks.delete(userId);
    }
  }

  /** 읽기와 쓰기 사이의 양보(DB 왕복). 잠금이 없으면 여기서 다른 요청이 끼어든다. */
  protected yieldNow(): Promise<void> {
    return new Promise((resolve) => setImmediate(resolve));
  }

  /** check (balance >= 0) 제약. 위반이면 예외 — 호출 측이 바꾼 값을 되돌린다. */
  protected setBalance(userId: string, balance: number): void {
    if (balance < 0) {
      this.constraintViolations += 1;
      throw Object.assign(new Error("new row violates check constraint credit_accounts_balance_nonnegative"), { code: "23514" });
    }
    this.accounts.set(userId, { balance });
    this.minBalanceSeen = Math.min(this.minBalanceSeen, balance);
  }

  protected spendable(userId: string, kind?: "paid" | "bonus"): FakeLot[] {
    const now = this.nowMs();
    return this.lots
      .filter((l) => l.userId === userId && l.remaining > 0 && (l.expiresAt === null || l.expiresAt > now) && (kind === undefined || l.kind === kind))
      .sort((a, b) => {
        if (a.txn !== b.txn) return a.txn - b.txn;
        if (a.kind !== b.kind) return a.kind === "paid" ? -1 : 1;
        return a.seq - b.seq;
      });
  }

  private activeCharge(userId: string, chargeKey: string): FakeCharge | undefined {
    return this.charges.find((c) => c.userId === userId && c.chargeKey === chargeKey && (c.status === "held" || c.status === "committed"));
  }

  getCreditSettings(): Promise<CreditSettings> {
    this.enter("getCreditSettings");
    return Promise.resolve({ ...this.settings });
  }

  getAccountBalance(userId: string): Promise<CreditAccountBalance> {
    this.enter("getAccountBalance");
    const account = this.accounts.get(userId);
    return Promise.resolve({ hasAccount: account !== undefined, balance: account?.balance ?? 0 });
  }

  getBalanceDetail(userId: string): Promise<CreditBalanceDetail> {
    this.enter("getBalanceDetail");
    const account = this.accounts.get(userId);
    const lots = this.spendable(userId);
    return Promise.resolve({
      hasAccount: account !== undefined,
      balance: account?.balance ?? 0,
      paid: lots.filter((l) => l.kind === "paid").reduce((s, l) => s + l.remaining, 0),
      bonus: lots.filter((l) => l.kind === "bonus").reduce((s, l) => s + l.remaining, 0),
    });
  }

  listActivePacks(): Promise<CreditPackRecord[]> {
    this.enter("listActivePacks");
    return Promise.resolve(this.packs.map((p) => ({ ...p })));
  }

  async hold(input: CreditHoldInput): Promise<CreditHoldOutcome> {
    this.enter("hold");
    return this.withUserLock(input.userId, async () => {
      const account = this.accounts.get(input.userId);
      const existing = this.activeCharge(input.userId, input.chargeKey);
      if (existing) {
        return existing.status === "committed"
          ? { outcome: "already_charged", chargeId: existing.id }
          : { outcome: "joined", chargeId: existing.id };
      }
      // SQL과 같다: 잔액 판정 전에 이 회원의 기간 지난 lot을 먼저 소멸시킨다(잔액에 만료분이 남아 lot이 모자라지 않게).
      if (account) this.expireUserLocked(input.userId);
      const balance = this.accounts.get(input.userId)?.balance ?? 0;
      if (!account || balance < input.credits) return { outcome: "insufficient", balance };
      // 읽기(배분 계산) — 쓰기는 양보 뒤에 한다. 잠금이 없으면 그사이 다른 요청이 같은 lot·잔액을 읽는다.
      const allocations: FakeCharge["allocations"] = [];
      let need = input.credits;
      for (const lot of this.spendable(input.userId)) {
        if (need === 0) break;
        const take = Math.min(need, lot.remaining);
        allocations.push({ lotId: lot.id, kind: lot.kind, credits: take });
        need -= take;
      }
      if (need > 0) throw new Error("credit_hold: lots short");
      await this.yieldNow();
      // 쓰기(트랜잭션): 제약(lot remaining ≥ 0, balance ≥ 0)을 모두 확인한 뒤에만 바꾼다 — 실패하면 아무것도 바뀌지 않는다.
      for (const a of allocations) {
        const lot = this.lots.find((l) => l.id === a.lotId);
        if (!lot || lot.remaining - a.credits < 0) {
          this.constraintViolations += 1;
          throw Object.assign(new Error("new row violates check constraint credit_lots_remaining_credits_check"), { code: "23514" });
        }
      }
      const latest = this.accounts.get(input.userId)?.balance ?? 0;
      this.setBalance(input.userId, latest - input.credits);
      for (const a of allocations) {
        const lot = this.lots.find((l) => l.id === a.lotId);
        if (lot) lot.remaining -= a.credits;
      }
      const charge: FakeCharge = {
        id: randomUUID(),
        userId: input.userId,
        chargeKey: input.chargeKey,
        problemId: input.problemId,
        route: input.route,
        credits: input.credits,
        status: "held",
        allocations,
        chatCount: 0,
        holdExpiresAt: this.nowMs() + input.ttlSeconds * 1000,
        releaseReason: null,
      };
      this.charges.push(charge);
      this.ledger.push({
        userId: input.userId,
        entryType: "hold",
        delta: -input.credits,
        paidDelta: 0 - allocations.filter((a) => a.kind === "paid").reduce((s, a) => s + a.credits, 0),
        bonusDelta: 0 - allocations.filter((a) => a.kind === "bonus").reduce((s, a) => s + a.credits, 0),
        balanceAfter: latest - input.credits,
        chargeId: charge.id,
        idempotencyKey: `hold:${charge.id}`,
      });
      return { outcome: "held", chargeId: charge.id, balance: latest - input.credits };
    });
  }

  async commit(chargeId: string): Promise<CreditCommitOutcome> {
    this.enter("commit");
    await this.yieldNow();
    const charge = this.charges.find((c) => c.id === chargeId);
    if (!charge) return "not_found";
    if (charge.status === "committed") return "already_committed";
    if (charge.status === "released") return "released";
    charge.status = "committed";
    this.ledger.push({
      userId: charge.userId,
      entryType: "commit",
      delta: 0,
      paidDelta: 0,
      bonusDelta: 0,
      balanceAfter: this.balanceOf(charge.userId),
      chargeId,
      idempotencyKey: `commit:${chargeId}`,
    });
    return "committed";
  }

  private releaseLocked(charge: FakeCharge, reason: string): CreditReleaseOutcome {
    if (charge.status !== "held") return "not_held";
    for (const a of charge.allocations) {
      const lot = this.lots.find((l) => l.id === a.lotId);
      if (lot) lot.remaining += a.credits;
    }
    const balance = this.balanceOf(charge.userId) + charge.credits;
    this.setBalance(charge.userId, balance);
    charge.status = "released";
    charge.releaseReason = reason;
    this.ledger.push({
      userId: charge.userId,
      entryType: "release",
      delta: charge.credits,
      paidDelta: charge.allocations.filter((a) => a.kind === "paid").reduce((s, a) => s + a.credits, 0),
      bonusDelta: charge.allocations.filter((a) => a.kind === "bonus").reduce((s, a) => s + a.credits, 0),
      balanceAfter: balance,
      chargeId: charge.id,
      idempotencyKey: `release:${charge.id}`,
    });
    return "released";
  }

  async release(chargeId: string, reason: string): Promise<CreditReleaseOutcome> {
    this.enter("release");
    const charge = this.charges.find((c) => c.id === chargeId);
    if (!charge) return "not_found";
    return this.withUserLock(charge.userId, async () => {
      await this.yieldNow();
      return this.releaseLocked(charge, reason);
    });
  }

  async sweepHolds(limit: number): Promise<number> {
    this.enter("sweepHolds");
    const now = this.nowMs();
    const due = this.charges
      .filter((c) => c.status === "held" && c.holdExpiresAt <= now)
      .sort((a, b) => a.holdExpiresAt - b.holdExpiresAt)
      .slice(0, limit);
    let released = 0;
    for (const charge of due) {
      const outcome = await this.withUserLock(charge.userId, () => Promise.resolve(this.releaseLocked(charge, "expired")));
      if (outcome === "released") released += 1;
    }
    return released;
  }

  /** 한 회원의 기간 지난 lot 소멸(잠금 안에서 부른다). lot마다 원장 `expire` 1건, 멱등 키 `expire:<lot id>`. 정리한 lot 수. */
  protected expireUserLocked(userId: string): number {
    const now = this.nowMs();
    let count = 0;
    for (const lot of this.lots) {
      if (lot.userId !== userId || lot.remaining <= 0 || lot.expiresAt === null || lot.expiresAt > now) continue;
      const amount = lot.remaining;
      lot.remaining = 0;
      const balance = this.balanceOf(userId) - amount;
      this.setBalance(userId, balance);
      this.ledger.push({
        userId,
        entryType: "expire",
        delta: -amount,
        paidDelta: lot.kind === "paid" ? -amount : 0,
        bonusDelta: lot.kind === "bonus" ? -amount : 0,
        balanceAfter: balance,
        chargeId: null,
        idempotencyKey: `expire:${lot.id}`,
      });
      count += 1;
    }
    return count;
  }

  async expireLots(limit: number): Promise<number> {
    this.enter("expireLots");
    const now = this.nowMs();
    const users = [...new Set(this.lots.filter((l) => l.remaining > 0 && l.expiresAt !== null && l.expiresAt <= now).map((l) => l.userId))].slice(0, limit);
    let total = 0;
    for (const userId of users) {
      total += await this.withUserLock(userId, () => Promise.resolve(this.expireUserLocked(userId)));
    }
    return total;
  }

  hasActiveCharge(userId: string, chargeKey: string): Promise<boolean> {
    this.enter("hasActiveCharge");
    return Promise.resolve(this.activeCharge(userId, chargeKey) !== undefined);
  }

  countChat(chargeId: string, delta: 1 | -1, limit: number | null): Promise<boolean> {
    this.enter("countChat");
    const charge = this.charges.find((c) => c.id === chargeId);
    if (delta === -1) {
      if (charge) charge.chatCount = Math.max(charge.chatCount - 1, 0);
      return Promise.resolve(true);
    }
    if (!charge || charge.status === "released" || (limit !== null && charge.chatCount >= limit)) return Promise.resolve(false);
    charge.chatCount += 1;
    return Promise.resolve(true);
  }

  takePrecall(userId: string, kstDay: string, limit: number): Promise<boolean> {
    this.enter("takePrecall");
    const key = `${userId}|${kstDay}`;
    const count = this.precall.get(key) ?? 0;
    if (count >= limit) return Promise.resolve(false);
    this.precall.set(key, count + 1);
    return Promise.resolve(true);
  }

  protected grantLocked(
    userId: string,
    paid: number,
    bonus: number,
    key: string,
    entryType: "grant" | "admin_grant",
    expiresAt: number | null,
    creditOrderId: string | null = null,
  ): CreditGrantOutcome {
    if (this.ledger.some((e) => e.idempotencyKey === key)) return { outcome: "duplicate", balance: this.balanceOf(userId) };
    this.txnSeq += 1;
    for (const [kind, amount] of [
      ["paid", paid],
      ["bonus", bonus],
    ] as const) {
      if (amount > 0) {
        this.seq += 1;
        this.lots.push({ id: randomUUID(), userId, kind, original: amount, remaining: amount, expiresAt, seq: this.seq, txn: this.txnSeq, creditOrderId });
      }
    }
    const balance = this.balanceOf(userId) + paid + bonus;
    this.setBalance(userId, balance);
    this.ledger.push({ userId, entryType, delta: paid + bonus, paidDelta: paid, bonusDelta: bonus, balanceAfter: balance, chargeId: null, idempotencyKey: key });
    return { outcome: "granted", balance };
  }

  async grant(input: CreditGrantInput): Promise<CreditGrantOutcome> {
    this.enter("grant");
    if (input.paid < 0 || input.bonus < 0 || input.paid + input.bonus <= 0) throw new Error("credit_grant: credits must be positive");
    return this.withUserLock(input.userId, () =>
      Promise.resolve(this.grantLocked(input.userId, input.paid, input.bonus, input.idempotencyKey, "grant", input.expiresAt?.getTime() ?? null)),
    );
  }

  async adminAdjust(input: CreditAdminAdjustInput): Promise<CreditAdminAdjustOutcome> {
    this.enter("adminAdjust");
    if (input.delta === 0 || input.reason.trim() === "") throw new Error("credit_admin_adjust: invalid arguments");
    return this.withUserLock(input.userId, (): Promise<CreditAdminAdjustOutcome> => {
      if (input.delta > 0) {
        const paid = input.kind === "paid" ? input.delta : 0;
        const bonus = input.kind === "bonus" ? input.delta : 0;
        const result = this.grantLocked(input.userId, paid, bonus, input.idempotencyKey, "admin_grant", null);
        return Promise.resolve({ outcome: result.outcome === "granted" ? "granted" : "duplicate", balance: result.balance });
      }
      if (!this.accounts.has(input.userId)) return Promise.resolve({ outcome: "insufficient", balance: 0 });
      if (this.ledger.some((e) => e.idempotencyKey === input.idempotencyKey)) {
        return Promise.resolve({ outcome: "duplicate", balance: this.balanceOf(input.userId) });
      }
      let need = -input.delta;
      const lots = this.spendable(input.userId, input.kind).sort((a, b) => a.seq - b.seq);
      const available = lots.reduce((s, l) => s + l.remaining, 0);
      if (available < need || this.balanceOf(input.userId) < need) {
        return Promise.resolve({ outcome: "insufficient", balance: this.balanceOf(input.userId) });
      }
      for (const lot of lots) {
        if (need === 0) break;
        const take = Math.min(need, lot.remaining);
        lot.remaining -= take;
        need -= take;
      }
      const balance = this.balanceOf(input.userId) + input.delta;
      this.setBalance(input.userId, balance);
      this.ledger.push({
        userId: input.userId,
        entryType: "admin_revoke",
        delta: input.delta,
        paidDelta: input.kind === "paid" ? input.delta : 0,
        bonusDelta: input.kind === "bonus" ? input.delta : 0,
        balanceAfter: balance,
        chargeId: null,
        idempotencyKey: input.idempotencyKey,
      });
      return Promise.resolve({ outcome: "revoked", balance });
    });
  }

  getSourceProblemId(problemId: string): Promise<string | null> {
    this.enter("getSourceProblemId");
    return Promise.resolve(this.sourceProblemIds.get(problemId) ?? null);
  }

  listLedger(userId: string, { before, limit }: { before: CreditLedgerCursor | null; limit: number }): Promise<CreditLedgerRow[]> {
    this.enter("listLedger");
    const rows = this.ledger
      .filter((entry) => entry.userId === userId && entry.delta !== 0)
      .map((entry) => ({
        id: entry.id ?? "",
        entryType: entry.entryType,
        delta: entry.delta,
        balanceAfter: entry.balanceAfter,
        createdAt: new Date(entry.createdAtMs ?? 0).toISOString(),
      }))
      .sort((a, b) => (a.createdAt === b.createdAt ? b.id.localeCompare(a.id) : b.createdAt.localeCompare(a.createdAt)))
      .filter((row) => !before || row.createdAt < before.createdAt || (row.createdAt === before.createdAt && row.id < before.id));
    return Promise.resolve(rows.slice(0, limit));
  }
}
