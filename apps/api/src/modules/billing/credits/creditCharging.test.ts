/**
 * 선불 크레딧 C1 — 문제 단위 차감 서비스. 저장소는 SQL RPC 의미를 옮긴 메모리 fake(`fakeCreditRepository.ts`)다.
 * (이 저장소에는 DB 통합 테스트 틀이 없다 — 잠금·제약은 fake가 흉내 내고, SQL은 마이그레이션 파일에서 검토한다.)
 */
import type { Request } from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inMemoryProblemStore } from "../../../infrastructure/store/inMemoryProblemStore";
import { FakeCreditRepository } from "../../../test-support/fakeCreditRepository";
import type { CreditAccessMode } from "../getEntitlement";
import { resetBillingAlerts } from "../opsAlert";
import { createCreditCharging, createCreditSweep, createCreditStatusService, type CreditChargingService } from "./creditCharging";
import { DEFAULT_CREDIT_SETTINGS, type CreditSettings } from "./creditSettings";
import { setRequestCreditMode } from "./requestCreditMode";

const USER = "22222222-2222-4222-8222-222222222222";
const SETTINGS: CreditSettings = { ...DEFAULT_CREDIT_SETTINGS, enabled: true };

let repo: FakeCreditRepository;
let charging: CreditChargingService;
let alerts: string[];

function creditRequest(overrides: Partial<CreditAccessMode> = {}, settings: Partial<CreditSettings> = {}): Request {
  const req = {} as Request;
  setRequestCreditMode(req, {
    kind: "credit",
    userId: USER,
    balance: repo.balanceOf(USER),
    sufficient: true,
    settings: { ...SETTINGS, ...settings },
    ...overrides,
  });
  return req;
}

async function grant(paid: number, bonus = 0, key = `grant-${paid}-${bonus}`): Promise<void> {
  await repo.grant({ userId: USER, paid, bonus, idempotencyKey: key, source: "toss" });
}

beforeEach(() => {
  repo = new FakeCreditRepository();
  repo.settings = { ...SETTINGS };
  charging = createCreditCharging({ repo, clock: () => new Date("2027-01-10T03:00:00Z") });
  alerts = [];
  resetBillingAlerts();
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    alerts.push(args.map(String).join(" "));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("동시 예약", () => {
  it("서로 다른 문제 50개를 동시에 예약해도 잔액은 음수가 되지 않는다(100크레딧 → 10건만)", async () => {
    await grant(100);
    const results = await Promise.all(
      Array.from({ length: 50 }, (_, i) => charging.begin(creditRequest(), { problemId: `p-${i}`, route: "solve" })),
    );
    const held = results.filter((r) => r.ok && r.ticket.active);
    const blocked = results.filter((r) => !r.ok);
    expect(held).toHaveLength(10);
    expect(blocked).toHaveLength(40);
    for (const r of blocked) if (!r.ok) expect(r.error.details).toEqual({ reason: "credits_exhausted" });
    expect(repo.balanceOf(USER)).toBe(0);
    expect(repo.minBalanceSeen).toBe(0);
    expect(repo.constraintViolations).toBe(0);
    expect(repo.lots.every((l) => l.remaining >= 0)).toBe(true);
    // 원장 합계 = 잔액
    expect(repo.ledger.reduce((s, e) => s + e.delta, 0)).toBe(repo.balanceOf(USER));
  });

  it("같은 문제 50개를 동시에 예약해도 차감 행은 하나다", async () => {
    await grant(100);
    const results = await Promise.all(Array.from({ length: 50 }, () => charging.begin(creditRequest(), { problemId: "same", route: "chat" })));
    expect(results.every((r) => r.ok)).toBe(true);
    expect(repo.charges).toHaveLength(1);
    expect(repo.balanceOf(USER)).toBe(90);
    await Promise.all(results.map((r) => (r.ok ? r.ticket.commit() : Promise.resolve())));
    expect(repo.committedCharges()).toHaveLength(1);
  });

  it("(대조군) 잠금이 없으면 이 테스트가 경합을 잡아낸다", async () => {
    await grant(100);
    repo.lockless = true;
    await Promise.all(Array.from({ length: 50 }, (_, i) => charging.begin(creditRequest(), { problemId: `p-${i}`, route: "solve" })));
    expect(repo.constraintViolations).toBeGreaterThan(0);
  });
});

describe("차감 순서·확정·반환", () => {
  it("충전 거래 오래된 순서로 쓴다(C2 FIFO) — 먼저 지급된 보너스를 나중 유상보다 먼저", async () => {
    await grant(0, 20, "bonus-first");
    await grant(15, 0, "paid-later");
    const paidLot = repo.lots.find((l) => l.kind === "paid");
    const bonusLot = repo.lots.find((l) => l.kind === "bonus");
    await charging.begin(creditRequest(), { problemId: "a", route: "solve" });
    expect(bonusLot?.remaining).toBe(10);
    expect(paidLot?.remaining).toBe(15);
    await charging.begin(creditRequest(), { problemId: "b", route: "solve" });
    expect(bonusLot?.remaining).toBe(0);
    expect(paidLot?.remaining).toBe(15);
    // 세 번째: 보너스가 끝났으니 다음 거래(유상)
    await charging.begin(creditRequest(), { problemId: "c", route: "solve" });
    expect(paidLot?.remaining).toBe(5);
    const holds = repo.ledger.filter((e) => e.entryType === "hold");
    expect(holds.map((e) => [e.paidDelta, e.bonusDelta])).toEqual([
      [0, -10],
      [0, -10],
      [-10, 0],
    ]);
  });

  it("한 충전 거래 안에서는 유상 → 그 거래 보너스, 그다음 거래로 넘어간다", async () => {
    await grant(5, 8, "txn-1");
    await grant(20, 3, "txn-2");
    await charging.begin(creditRequest(), { problemId: "a", route: "solve" });
    await charging.begin(creditRequest(), { problemId: "b", route: "solve" });
    const holds = repo.ledger.filter((e) => e.entryType === "hold");
    // 1차: txn-1 유상 5 + txn-1 보너스 5 / 2차: txn-1 보너스 3 + txn-2 유상 7
    expect(holds.map((e) => [e.paidDelta, e.bonusDelta])).toEqual([
      [-5, -5],
      [-7, -3],
    ]);
    const txn2Bonus = repo.lots.filter((l) => l.kind === "bonus")[1];
    expect(txn2Bonus?.remaining).toBe(3);
  });

  it("성공하면 확정 — 같은 문제는 잔액 0이어도 계속 쓴다(새 차감 없음)", async () => {
    await grant(10);
    const first = await charging.begin(creditRequest(), { problemId: "p", route: "diagnose" });
    if (!first.ok) throw new Error("expected ok");
    await first.ticket.commit();
    expect(repo.balanceOf(USER)).toBe(0);
    const again = await charging.begin(creditRequest({ sufficient: false, balance: 0 }), { problemId: "p", route: "chat" });
    expect(again.ok).toBe(true);
    expect(repo.committedCharges()).toHaveLength(1);
    // 다른 문제는 막힌다
    const other = await charging.begin(creditRequest({ sufficient: false, balance: 0 }), { problemId: "q", route: "solve" });
    expect(other.ok).toBe(false);
  });

  it("오류면 반환 — 잔액·lot이 되돌아오고 같은 문제를 다시 예약할 수 있다", async () => {
    await grant(10);
    const r = await charging.begin(creditRequest(), { problemId: "p", route: "solve" });
    if (!r.ok) throw new Error("expected ok");
    await r.ticket.release("error");
    expect(repo.balanceOf(USER)).toBe(10);
    expect(repo.lots[0]?.remaining).toBe(10);
    expect(repo.charges[0]?.status).toBe("released");
    await r.ticket.commit(); // 반환 뒤 확정은 아무것도 하지 않는다
    expect(repo.committedCharges()).toHaveLength(0);
    const again = await charging.begin(creditRequest(), { problemId: "p", route: "solve" });
    expect(again.ok && again.ticket.active).toBe(true);
  });

  it("확정 뒤 반환은 아무것도 하지 않는다", async () => {
    await grant(10);
    const r = await charging.begin(creditRequest(), { problemId: "p", route: "solve" });
    if (!r.ok) throw new Error("expected ok");
    await r.ticket.commit();
    await r.ticket.release("error");
    expect(repo.balanceOf(USER)).toBe(0);
    expect(repo.charges[0]?.status).toBe("committed");
  });

  it("합류한 요청은 오류여도 남의 예약을 반환하지 않고, 성공하면 확정한다", async () => {
    await grant(10);
    const owner = await charging.begin(creditRequest(), { problemId: "p", route: "solve" });
    const joiner = await charging.begin(creditRequest(), { problemId: "p", route: "suggestions" });
    if (!owner.ok || !joiner.ok) throw new Error("expected ok");
    await joiner.ticket.release("error");
    expect(repo.charges[0]?.status).toBe("held");
    const joiner2 = await charging.begin(creditRequest(), { problemId: "p", route: "chat" });
    if (!joiner2.ok) throw new Error("expected ok");
    await joiner2.ticket.commit();
    expect(repo.charges[0]?.status).toBe("committed");
    await owner.ticket.release("error"); // 이미 확정 → 반환 안 됨
    expect(repo.balanceOf(USER)).toBe(0);
  });

  it("확정 전에 예약이 반환됐으면(기한 만료) 다시 예약해 확정한다", async () => {
    await grant(20);
    let now = Date.parse("2027-01-10T03:00:00Z");
    repo.nowMs = () => now;
    const r = await charging.begin(creditRequest(), { problemId: "p", route: "solve" });
    if (!r.ok) throw new Error("expected ok");
    now += 31 * 60_000;
    expect(await createCreditSweep(repo).sweep()).toBe(1);
    expect(repo.balanceOf(USER)).toBe(20);
    await r.ticket.commit();
    expect(repo.committedCharges()).toHaveLength(1);
    expect(repo.balanceOf(USER)).toBe(10);
  });
});

describe("기한 지난 예약 반환(tick)", () => {
  it("TTL이 지난 held만 반환하고 확정·기한 전은 그대로 둔다", async () => {
    await grant(30);
    let now = Date.parse("2027-01-10T03:00:00Z");
    repo.nowMs = () => now;
    const stale = await charging.begin(creditRequest(), { problemId: "stale", route: "solve" });
    const done = await charging.begin(creditRequest(), { problemId: "done", route: "solve" });
    if (!stale.ok || !done.ok) throw new Error("expected ok");
    await done.ticket.commit();
    now += 31 * 60_000;
    const fresh = await charging.begin(creditRequest(), { problemId: "fresh", route: "solve" });
    expect(fresh.ok).toBe(true);
    expect(await createCreditSweep(repo).sweep()).toBe(1);
    const byKey = Object.fromEntries(repo.charges.map((c) => [c.chargeKey, c.status]));
    expect(byKey).toEqual({ stale: "released", done: "committed", fresh: "held" });
    expect(repo.charges.find((c) => c.chargeKey === "stale")?.releaseReason).toBe("expired");
    expect(repo.balanceOf(USER)).toBe(10);
  });
});

describe("차감 대상이 아니면 DB 호출 0", () => {
  it("요청에 크레딧 모드가 없으면(Basic·무료 운영·체험·스위치 off) 아무것도 하지 않는다", async () => {
    const req = {} as Request;
    const r = await charging.begin(req, { problemId: "p", route: "solve", chat: true });
    expect(r.ok && r.ticket.active).toBe(false);
    if (r.ok) {
      await r.ticket.commit();
      await r.ticket.release("error");
    }
    expect(await charging.admitUnchargedCall(req, "p")).toBeNull();
    expect(await charging.admitUnchargedCall(req, null)).toBeNull();
    expect(repo.totalCalls()).toBe(0);
  });
});

describe("DC-6 차감 RPC 오류는 허용 + [billing-alert]", () => {
  it("예약 실패 → 차감 없이 허용, credit_charge_failed 알림", async () => {
    await grant(10);
    repo.failures.hold = new Error("connection reset");
    const r = await charging.begin(creditRequest(), { problemId: "p", route: "solve" });
    expect(r.ok && r.ticket.active).toBe(false);
    expect(alerts.some((line) => line.includes("[billing-alert]") && line.includes("credit_charge_failed"))).toBe(true);
    expect(repo.balanceOf(USER)).toBe(10);
  });

  it("확정 실패 → 던지지 않고 알림", async () => {
    await grant(10);
    const r = await charging.begin(creditRequest(), { problemId: "p", route: "solve" });
    if (!r.ok) throw new Error("expected ok");
    repo.failures.commit = new Error("timeout");
    await expect(r.ticket.commit()).resolves.toBeUndefined();
    expect(alerts.some((line) => line.includes("credit_charge_failed"))).toBe(true);
  });
});

describe("문제당 질문 상한(DC-3)·하루 인식 상한(DC-4)", () => {
  it("상한이 null이면 세지 않는다", async () => {
    await grant(10);
    for (let i = 0; i < 5; i += 1) {
      const r = await charging.begin(creditRequest(), { problemId: "p", route: "chat", chat: true });
      expect(r.ok).toBe(true);
    }
    expect(repo.calls.countChat ?? 0).toBe(0);
  });

  it("상한 3이면 4번째 질문은 429, 실패한 질문은 세지 않는다", async () => {
    await grant(10);
    const opts = { chatLimitPerProblem: 3 };
    const first = await charging.begin(creditRequest({}, opts), { problemId: "p", route: "chat", chat: true });
    if (!first.ok) throw new Error("expected ok");
    await first.ticket.release("error"); // 실패 → 질문 수·예약 모두 되돌림
    for (let i = 0; i < 3; i += 1) {
      const r = await charging.begin(creditRequest({}, opts), { problemId: "p", route: "chat", chat: true });
      if (!r.ok) throw new Error(`expected ok at ${i}`);
      await r.ticket.commit();
    }
    const over = await charging.begin(creditRequest({}, opts), { problemId: "p", route: "chat", chat: true });
    expect(over.ok).toBe(false);
    if (!over.ok) {
      expect(over.error.status).toBe(429);
      expect(over.error.details).toEqual({ reason: "chat_limit" });
    }
    expect(repo.committedCharges()).toHaveLength(1);
  });

  it("이미 확정된 문제에서 실패한 질문도 질문 수를 되돌린다", async () => {
    await grant(10);
    const opts = { chatLimitPerProblem: 1 };
    const solved = await charging.begin(creditRequest(), { problemId: "p", route: "solve" });
    if (!solved.ok) throw new Error("expected ok");
    await solved.ticket.commit();
    const failed = await charging.begin(creditRequest({}, opts), { problemId: "p", route: "chat", chat: true });
    if (!failed.ok) throw new Error("expected ok");
    await failed.ticket.release("error");
    expect(repo.charges[0]?.chatCount).toBe(0);
    expect(repo.charges[0]?.status).toBe("committed");
    const ok = await charging.begin(creditRequest({}, opts), { problemId: "p", route: "chat", chat: true });
    expect(ok.ok).toBe(true);
  });

  it("하루 인식 상한 2: 세 번째는 429, 다음 날은 다시 된다", async () => {
    let now = new Date("2027-01-10T03:00:00Z");
    const local = createCreditCharging({ repo, clock: () => now });
    const req = creditRequest({}, { unchargedPrecallDailyLimit: 2 });
    expect(await local.admitUnchargedCall(req, null)).toBeNull();
    expect(await local.admitUnchargedCall(req, "uncharged")).toBeNull();
    const blocked = await local.admitUnchargedCall(req, null);
    expect(blocked?.status).toBe(429);
    expect(blocked?.details).toEqual({ reason: "precall_daily_limit" });
    now = new Date("2027-01-10T15:00:00Z"); // KST 1/11 00:00
    expect(await local.admitUnchargedCall(req, null)).toBeNull();
  });

  it("하루 인식 상한은 이미 차감된 문제의 줄 인식을 세지 않는다(L1 §6B.5)", async () => {
    await grant(10);
    const r = await charging.begin(creditRequest(), { problemId: "charged", route: "diagnose" });
    if (!r.ok) throw new Error("expected ok");
    await r.ticket.commit();
    const req = creditRequest({}, { unchargedPrecallDailyLimit: 1 });
    for (let i = 0; i < 5; i += 1) expect(await charging.admitUnchargedCall(req, "charged")).toBeNull();
    expect(repo.calls.takePrecall ?? 0).toBe(0);
    // 상한 1은 아직 남아 있다 — 차감 안 된 문제 1회는 통과, 2회째는 429
    expect(await charging.admitUnchargedCall(req, "fresh")).toBeNull();
    expect((await charging.admitUnchargedCall(req, null))?.status).toBe(429);
  });

  it("상한이 없고 잔액이 충분하면 줄 인식은 차감 여부도 읽지 않는다", async () => {
    await grant(10);
    expect(await charging.admitUnchargedCall(creditRequest(), "p")).toBeNull();
    expect(repo.calls.hasActiveCharge ?? 0).toBe(0);
    expect(repo.calls.takePrecall ?? 0).toBe(0);
  });

  it("줄 인식: 잔액 부족이어도 이미 차감된 문제면 통과, 아니면 402", async () => {
    await grant(10);
    const r = await charging.begin(creditRequest(), { problemId: "p", route: "diagnose" });
    if (!r.ok) throw new Error("expected ok");
    await r.ticket.commit();
    const poor = creditRequest({ sufficient: false, balance: 0 });
    expect(await charging.admitUnchargedCall(poor, "p")).toBeNull();
    expect((await charging.admitUnchargedCall(poor, "q"))?.details).toEqual({ reason: "credits_exhausted" });
  });
});

describe("재열람 계보", () => {
  it("스위치 off면 null(계보 저장 안 함)", async () => {
    repo.settings = { ...SETTINGS, enabled: false };
    expect(await charging.resolveReopenRoot(USER, "src")).toBeNull();
  });

  it("스위치 off여도 토스 심사 계정은 계보를 잇는다 — 무료 운영 중에도 차감되므로 다시 풀 때 두 번 차감하지 않게", async () => {
    repo.settings = { ...SETTINGS, enabled: false };
    repo.sourceProblemIds.set("reopened-review", "root-review");
    const review = createCreditCharging({ repo, clock: () => new Date("2027-01-10T03:00:00Z"), reviewUserIds: [USER] });
    expect(await review.resolveReopenRoot(USER, "reopened-review")).toBe("root-review");
    expect(await review.resolveReopenRoot(USER, "plain-review")).toBe("plain-review");
    expect(await review.resolveReopenRoot("someone-else", "plain-review")).toBeNull();
  });

  it("메모리에 원본이 있으면 그 root, 없으면 DB, 그것도 없으면 원본 자신", async () => {
    inMemoryProblemStore.set({
      problemId: "reopened-1",
      userId: USER,
      grade: "M2",
      problem: { recognizedText: "x", recognizedLatex: "x" },
      createdAt: new Date().toISOString(),
      rootProblemId: "root-0",
    });
    expect(await charging.resolveReopenRoot(USER, "reopened-1")).toBe("root-0");
    repo.sourceProblemIds.set("db-reopened", "root-db");
    expect(await charging.resolveReopenRoot(USER, "db-reopened")).toBe("root-db");
    expect(await charging.resolveReopenRoot(USER, "plain")).toBe("plain");
  });
});

describe("잔액·충전권 조회", () => {
  it("유상·보너스·충전권(보너스 포함 총량)", async () => {
    await grant(300, 20);
    const status = await createCreditStatusService(repo).getStatus(USER);
    expect(status).toMatchObject({ enabled: true, balance: 320, paidBalance: 300, bonusBalance: 20, creditsPerProblem: 10, wonPerCredit: 100 });
    expect(status.packs.map((p) => [p.amount, p.credits, p.bonusCredits, p.totalCredits])).toEqual([
      [10000, 100, 0, 100],
      [30000, 300, 20, 320],
      [50000, 500, 50, 550],
    ]);
  });
});

describe("관리자 조정·지급 멱등", () => {
  it("같은 키 지급은 한 번만, 회수는 해당 종류 잔액 안에서만", async () => {
    await grant(100, 0, "order-1");
    await grant(100, 0, "order-1");
    expect(repo.balanceOf(USER)).toBe(100);
    expect(await repo.adminAdjust({ userId: USER, delta: -30, kind: "bonus", idempotencyKey: "rv-1", reason: "test" })).toEqual({
      outcome: "insufficient",
      balance: 100,
    });
    expect(await repo.adminAdjust({ userId: USER, delta: -30, kind: "paid", idempotencyKey: "rv-2", reason: "test" })).toEqual({
      outcome: "revoked",
      balance: 70,
    });
    expect(await repo.adminAdjust({ userId: USER, delta: -30, kind: "paid", idempotencyKey: "rv-2", reason: "test" })).toEqual({
      outcome: "duplicate",
      balance: 70,
    });
  });
});
