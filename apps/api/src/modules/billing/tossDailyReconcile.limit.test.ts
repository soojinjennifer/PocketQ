/** 3-2 QA LOW: 창 안 DB 주문이 상한에 걸리면 잘린 채 끝내지 않고 partial + 알림(coveredUntil 고정). */
import { afterEach, describe, expect, it, vi } from "vitest";
import { kst, PAID_SETTINGS } from "../../test-support/billingFixtures";
import { openConfig } from "../../test-support/billingPhase2Harness";
import { createInMemoryBillingStore } from "../../test-support/inMemoryBillingStore";
import { createFakeTossClient } from "../../infrastructure/payments/toss/fakeTossClient";
import { createPaymentSettlement } from "./paymentSettlement";
import { createTossDailyReconcileService, TOSS_DAILY_LEASE } from "./tossDailyReconcileService";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("tossDailyReconcile DB 주문 상한", () => {
  it("상한(2건)에 도달하면 partial·daily_reconcile_incomplete(db_order_limit), coveredUntil은 전진하지 않는다", async () => {
    const lines: string[] = [];
    vi.spyOn(console, "error").mockImplementation((line: unknown) => {
      lines.push(String(line));
    });
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    let now = kst("2027-01-15T10:00");
    const clock = () => now;
    const store = createInMemoryBillingStore({ clock, settings: PAID_SETTINGS, checkoutSettings: null });
    const toss = createFakeTossClient({ approvedAt: () => clock().toISOString() });
    const userId = "a0000001-0000-4000-8000-000000000001";
    store.addUser(userId);
    const sub = store.addSubscription({ userId, provider: "toss", status: "active" });
    for (let i = 0; i < 2; i += 1) {
      const created = await store.repo.createOrder({
        orderId: `pq_r_limit${String(i).padStart(27, "0")}`,
        userId: i === 0 ? userId : `b000000${i}-0000-4000-8000-000000000001`,
        subscriptionId: sub.id,
        kind: "initial",
        periodStart: new Date(kst("2027-02-01T00:00").getTime() + i * 1000),
        periodEnd: kst("2027-03-01T00:00"),
        amount: 27000,
        orderName: "x",
      });
      if (!("order" in created)) throw new Error("주문 생성 실패");
      store.patchOrder(created.order.id, { status: "paid", approvedAmount: 27000 });
    }
    const config = openConfig();
    const service = createTossDailyReconcileService({
      ops: store.opsRepo,
      settlement: createPaymentSettlement({ repo: store.repo, ops: store.opsRepo, clock }),
      tossFactory: () => toss.client,
      config,
      clock,
      holder: () => "h",
      nowMs: () => clock().getTime(),
      sleep: () => Promise.resolve(),
      dbOrderLimit: 2,
    });
    now = kst("2027-01-16T04:40");
    const result = await service.run();
    expect(result).toMatchObject({ partial: true });
    expect(lines.some((l) => l.includes('"kind":"daily_reconcile_incomplete"') && l.includes('"code":"db_order_limit"'))).toBe(true);
    expect(store.leases().find((l) => l.name === TOSS_DAILY_LEASE)?.lastResult).toMatchObject({ coveredUntil: null, partialStreak: 1 });
  });
});
