import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreditOrderRecord } from "../../../infrastructure/persistence/creditOrderRepository";
import { TossApiError, TossNetworkError, type TossPayment } from "../../../infrastructure/payments/toss/tossClient";
import { FakeCreditStore } from "../../../test-support/fakeCreditStore";
import { FakeTossPaymentClient } from "../../../test-support/fakeTossPaymentClient";
import { CREDIT_AUTO_REMAINDER_ALERT_AFTER, createCreditAutoRemainder, tossRemainder } from "./creditAutoRemainder";

const USER = "user-auto-remainder";
const NOW = new Date("2027-01-10T03:00:00.000Z");
let logs: string[] = [];
const alerts = (kind: string) => logs.filter((l) => l.startsWith("[billing-alert]") && l.includes(`"kind":"${kind}"`));

beforeEach(() => {
  logs = [];
  for (const method of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logs.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
    });
  }
});
afterEach(() => vi.restoreAllMocks());

async function world(options: { mode?: "test" | "live" | null; tossMode?: "test" | "live" } = {}) {
  const store = new FakeCreditStore();
  store.nowMs = () => NOW.getTime();
  const toss = new FakeTossPaymentClient();
  toss.now = () => NOW;
  const orderId = `cr_${"a".repeat(32)}`;
  await store.createOrder({
    userId: USER,
    packId: "credit_30000",
    orderId,
    tossMode: options.tossMode ?? "test",
    pricingVersion: "cpp10-wpc100",
    termsVersion: "terms-v1.2",
    refundPolicyVersion: "refund-v1",
    shownAmount: 30000,
    shownCredits: 320,
    shownCreditsPerProblem: 10,
    ageDeclaration: "adult_19_plus",
    guardianConsentId: null,
    consentedAt: NOW,
  });
  await store.markFailed(orderId, "TOSS_CANCELED_BEFORE_GRANT", "x", ["pending"]);
  const payment = toss.approve(orderId, `pk_${orderId}`, 30000);
  payment.status = "PARTIAL_CANCELED";
  payment.cancels = [{ transactionKey: "tx-first", cancelAmount: 1000, canceledAt: NOW.toISOString(), cancelStatus: "DONE" }];
  const auto = createCreditAutoRemainder({ orders: store, mode: options.mode === undefined ? "test" : options.mode });
  const order = (): CreditOrderRecord => {
    const found = store.orders[0];
    if (!found) throw new Error("order missing");
    return { ...found };
  };
  const snapshot = (): TossPayment => ({ ...payment, cancels: [...(payment.cancels ?? [])] });
  return { store, toss, orderId, payment, auto, order, snapshot };
}

describe("tossRemainder(금액 계산)", () => {
  it("남은 금액 = totalAmount − DONE 취소 합(상태 없음은 DONE으로 봄), 끝나지 않은 취소가 있으면 pendingCancel", () => {
    expect(tossRemainder({ totalAmount: 30000, cancels: [] })).toEqual({ remainder: 30000, pendingCancel: false });
    expect(
      tossRemainder({
        totalAmount: 30000,
        cancels: [
          { transactionKey: "a", cancelAmount: 1000, canceledAt: null, cancelStatus: "DONE" },
          { transactionKey: "b", cancelAmount: 500, canceledAt: null, cancelStatus: null },
          { transactionKey: "c", cancelAmount: 2000, canceledAt: null, cancelStatus: "IN_PROGRESS" },
        ],
      }),
    ).toEqual({ remainder: 28500, pendingCancel: true });
    expect(tossRemainder({ totalAmount: 30000, cancels: [{ transactionKey: "a", cancelAmount: 31000, canceledAt: null, cancelStatus: "DONE" }] }).remainder).toBe(0);
    expect(tossRemainder({ totalAmount: null, cancels: null }).remainder).toBe(0);
  });
});

describe("createCreditAutoRemainder", () => {
  it("성공: 토스를 다시 조회한 남은 금액으로 1회 취소(키 cra_, 사유), done + 알림, 주문·원장 불변", async () => {
    const w = await world();
    await w.auto.start(w.toss, w.order(), w.snapshot());
    expect(w.toss.lookupCalls).toContain(w.orderId);
    expect(w.toss.cancelCalls).toEqual([{ paymentKey: `pk_${w.orderId}`, input: { cancelReason: "결제 일부 취소로 남은 금액 자동 환불", cancelAmount: 29000, idempotencyKey: `cra_${w.orderId}` } }]);
    expect(w.store.refunds[0]).toMatchObject({ kind: "auto_remainder", status: "done", refundAmount: 29000 });
    expect(w.store.orders[0]).toMatchObject({ status: "failed", refundedAmount: 0 });
    expect(w.store.ledger).toHaveLength(0);
    expect(alerts("credit_auto_remainder_done")).toHaveLength(1);
  });

  it("감지 값이 옛 값이어도 보낼 때는 토스 최신 값으로 금액을 고친다(보내기 전 requested)", async () => {
    const w = await world();
    const stale = w.snapshot();
    w.payment.cancels = [...(w.payment.cancels ?? []), { transactionKey: "tx-second", cancelAmount: 4000, canceledAt: NOW.toISOString(), cancelStatus: "DONE" }];
    await w.auto.start(w.toss, w.order(), stale);
    expect(w.toss.cancelCalls[0]?.input.cancelAmount).toBe(25000);
    expect(w.store.refunds[0]).toMatchObject({ status: "done", refundAmount: 25000 });
  });

  it("두 감지 경로가 동시에 → 기록 1행·토스 취소 1회", async () => {
    const w = await world();
    await Promise.all([w.auto.start(w.toss, w.order(), w.snapshot()), w.auto.start(w.toss, w.order(), w.snapshot())]);
    expect(w.toss.cancelCalls).toHaveLength(1);
    expect(w.store.refunds).toHaveLength(1);
    expect(w.store.refunds[0]?.status).toBe("done");
    // 끝난 뒤 또 감지해도(우리 취소가 반영된 CANCELED) 보내지 않는다.
    await w.auto.start(w.toss, w.order(), w.snapshot());
    expect(w.toss.cancelCalls).toHaveLength(1);
  });

  it("끝나지 않은 토스 취소가 있으면 보내지 않고 기록만(알림), 끝난 뒤 retry가 남은 금액으로 보낸다", async () => {
    const w = await world();
    w.payment.cancels = [...(w.payment.cancels ?? []), { transactionKey: "tx-ip", cancelAmount: 2000, canceledAt: NOW.toISOString(), cancelStatus: "IN_PROGRESS" }];
    await w.auto.start(w.toss, w.order(), w.snapshot());
    expect(w.toss.cancelCalls).toHaveLength(0);
    expect(w.store.refunds[0]).toMatchObject({ status: "requested" });
    expect(alerts("credit_auto_remainder_pending")).toHaveLength(1);
    const second = w.payment.cancels[1];
    if (second) second.cancelStatus = "DONE";
    const refund = w.store.refunds[0];
    if (!refund) throw new Error("refund missing");
    const result = await w.auto.retry(w.toss, w.order(), { ...refund });
    expect(result.status).toBe("done");
    expect(w.toss.cancelCalls[0]?.input.cancelAmount).toBe(27000);
  });

  it("토스 4xx → 재조회로 전부 취소 확인되면 done", async () => {
    const w = await world();
    w.toss.cancelErrors.push(new TossApiError(400, "ALREADY_CANCELED_PAYMENT", "x"));
    // 거절 직후 재조회에는 전액 취소로 보이게 한다(상점관리자가 같은 때 남은 금액을 취소).
    const original = w.toss.getPaymentByOrderId.bind(w.toss);
    let calls = 0;
    vi.spyOn(w.toss, "getPaymentByOrderId").mockImplementation(async (id: string) => {
      calls += 1;
      const p = await original(id);
      return calls >= 2 ? { ...p, status: "CANCELED", cancels: [...(p.cancels ?? []), { transactionKey: "tx-admin", cancelAmount: 29000, canceledAt: null, cancelStatus: "DONE" }] } : p;
    });
    await w.auto.start(w.toss, w.order(), w.snapshot());
    expect(w.store.refunds[0]?.status).toBe("done");
    expect(alerts("credit_auto_remainder_failed")).toHaveLength(0);
  });

  it("토스 4xx이고 남은 금액이 그대로 → failed + critical, 자동 재시도 중단", async () => {
    const w = await world();
    w.toss.cancelErrors.push(new TossApiError(400, "NOT_CANCELABLE_PAYMENT", "x"));
    await w.auto.start(w.toss, w.order(), w.snapshot());
    expect(w.store.refunds[0]).toMatchObject({ status: "failed", tossCode: "NOT_CANCELABLE_PAYMENT" });
    const failed = alerts("credit_auto_remainder_failed");
    expect(failed).toHaveLength(1);
    expect(failed[0]).toContain('"level":"critical"');
    const refund = w.store.refunds[0];
    if (!refund) throw new Error("refund missing");
    await w.auto.retry(w.toss, w.order(), { ...refund });
    expect(w.toss.cancelCalls).toHaveLength(1);
  });

  it("네트워크·5xx → unknown, 같은 키로 재전송, 재전송 3회째에 critical 1회, 성공하면 done", async () => {
    const w = await world();
    w.toss.cancelErrors.push(new TossNetworkError("timeout", "t"));
    await w.auto.start(w.toss, w.order(), w.snapshot());
    expect(w.store.refunds[0]).toMatchObject({ status: "unknown", resendCount: 0 });
    for (let i = 1; i <= CREDIT_AUTO_REMAINDER_ALERT_AFTER + 1; i += 1) {
      w.toss.cancelErrors.push(new TossApiError(500, "FAILED_INTERNAL_SYSTEM_PROCESSING", "x"));
      const refund = w.store.refunds[0];
      if (!refund) throw new Error("refund missing");
      await w.auto.retry(w.toss, w.order(), { ...refund });
    }
    expect(w.store.refunds[0]).toMatchObject({ status: "unknown", resendCount: CREDIT_AUTO_REMAINDER_ALERT_AFTER + 1 });
    expect(alerts("credit_auto_remainder_failed")).toHaveLength(1);
    const refund = w.store.refunds[0];
    if (!refund) throw new Error("refund missing");
    expect((await w.auto.retry(w.toss, w.order(), { ...refund })).status).toBe("done");
    expect(new Set(w.toss.cancelCalls.map((c) => c.input.idempotencyKey))).toEqual(new Set([`cra_${w.orderId}`]));
    expect(new Set(w.toss.cancelCalls.map((c) => c.input.cancelAmount))).toEqual(new Set([29000]));
  });

  it("보낸 뒤 토스 남은 금액이 바뀌면 같은 키로 다른 금액을 보내지 않고 failed + critical", async () => {
    const w = await world();
    w.toss.cancelErrors.push(new TossNetworkError("timeout", "t"));
    await w.auto.start(w.toss, w.order(), w.snapshot());
    w.payment.cancels = [...(w.payment.cancels ?? []), { transactionKey: "tx-admin", cancelAmount: 5000, canceledAt: NOW.toISOString(), cancelStatus: "DONE" }];
    const refund = w.store.refunds[0];
    if (!refund) throw new Error("refund missing");
    expect((await w.auto.retry(w.toss, w.order(), { ...refund })).status).toBe("failed");
    expect(w.toss.cancelCalls).toHaveLength(1);
    expect(alerts("credit_auto_remainder_failed")[0]).toContain("amount_changed");
  });

  it("주문 키 모드가 지금 키와 다르면 보내지 않고 알림(기록은 남아 tick이 다시 본다)", async () => {
    const w = await world({ mode: "live" });
    await w.auto.start(w.toss, w.order(), w.snapshot());
    expect(w.toss.cancelCalls).toHaveLength(0);
    expect(w.toss.lookupCalls).toHaveLength(0);
    expect(w.store.refunds[0]?.status).toBe("requested");
    expect(alerts("credit_mode_mismatch")).toHaveLength(1);
  });

  it("toss가 없으면(웹훅) 기록만 한다", async () => {
    const w = await world();
    await w.auto.start(null, w.order(), w.snapshot());
    expect(w.toss.cancelCalls).toHaveLength(0);
    expect(w.store.refunds[0]).toMatchObject({ kind: "auto_remainder", status: "requested", refundAmount: 29000 });
  });

  it("지급된 주문은 대상 아님(order_granted) — 기록·전송 없음, 알림", async () => {
    const w = await world();
    w.store.patchOrder(w.orderId, { status: "paid", grantedAt: NOW });
    await w.auto.start(w.toss, w.order(), w.snapshot());
    expect(w.store.refunds).toHaveLength(0);
    expect(w.toss.cancelCalls).toHaveLength(0);
    expect(alerts("credit_auto_remainder_failed")[0]).toContain("order_granted");
  });
});
