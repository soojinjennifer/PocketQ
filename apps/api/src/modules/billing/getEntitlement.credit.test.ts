/**
 * 선불 크레딧 C1 — 판정 서비스(getEntitlement·checkAiAccess)의 크레딧 단계.
 * 구독·무료 운영·체험 사용자는 크레딧을 읽지 않고, 스위치 off면 잔액도 읽지 않는다.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BillingRepository } from "../../infrastructure/persistence/billingRepository";
import { FakeCreditRepository } from "../../test-support/fakeCreditRepository";
import { kst, PAID_SETTINGS } from "../../test-support/billingFixtures";
import type { SubscriptionSnapshot } from "./entitlement";
import { createEntitlementService } from "./getEntitlement";

const USER = { id: "11111111-1111-4111-8111-111111111111", createdAt: kst("2026-10-01T00:00").toISOString() };
const NOW = kst("2027-01-10T12:00");

function billingRepo(opts: { trialEndsAt?: Date; subscriptions?: SubscriptionSnapshot[] } = {}): BillingRepository & {
  getLastPaidSubscription: ReturnType<typeof vi.fn>;
} {
  return {
    getSettings: vi.fn(() => Promise.resolve(PAID_SETTINGS)),
    getTrialEndsAt: vi.fn(() => Promise.resolve(opts.trialEndsAt ?? kst("2026-10-31T00:00"))),
    getOpenSubscriptions: vi.fn(() => Promise.resolve(opts.subscriptions ?? [])),
    getLastPaidSubscription: vi.fn(() => Promise.resolve(null)),
  };
}

let credits: FakeCreditRepository;

beforeEach(() => {
  credits = new FakeCreditRepository();
  credits.settings = { ...credits.settings, enabled: true };
});

async function grant(paid: number, bonus = 0): Promise<void> {
  await credits.grant({ userId: USER.id, paid, bonus, idempotencyKey: `t-${paid}-${bonus}-${Math.random()}`, source: "admin" });
}

describe("getEntitlement — credit", () => {
  it("만료 사용자 + 잔액 ≥ 문제당 차감액 → credit, 안내 없음, 사유 없음", async () => {
    await grant(10);
    const service = createEntitlementService({ repo: billingRepo(), clock: () => NOW, credits });
    const result = await service.getEntitlement(USER);
    expect(result.decision.state).toBe("credit");
    expect(result.decision.canUseAi).toBe(true);
    expect(result.notice).toBeNull();
    expect(result.expiredReason).toBeNull();
    expect(result.credit).toMatchObject({ hasAccount: true, balance: 10 });
  });

  it("계정이 있는데 부족 → expired + credits_exhausted(결제 실패 이력이 없으면)", async () => {
    await grant(9);
    const repo = billingRepo();
    const service = createEntitlementService({ repo, clock: () => NOW, credits });
    const result = await service.getEntitlement(USER);
    expect(result.decision.state).toBe("expired");
    expect(result.expiredReason).toBe("credits_exhausted");
    expect(result.notice?.message).toMatch(/크레딧/);
    expect(repo.getLastPaidSubscription).toHaveBeenCalledTimes(1);
  });

  it("Q35: 결제 실패와 크레딧 부족이 겹치면 결제 실패 안내가 먼저", async () => {
    await grant(9);
    const repo = billingRepo();
    repo.getLastPaidSubscription.mockResolvedValue({
      provider: "toss",
      status: "past_due",
      currentPeriodStart: kst("2026-12-01T00:00"),
      currentPeriodEnd: kst("2027-01-01T00:00"),
      cancelSource: null,
      lastRenewalFailedAt: kst("2027-01-01T03:00"),
      refundedAt: null,
      appleAutoRenew: null,
    });
    const service = createEntitlementService({ repo, clock: () => NOW, credits });
    const result = await service.getEntitlement(USER);
    expect(result.expiredReason).toBe("payment_failed");
    expect(result.notice?.message).toBe("결제가 완료되지 않아 Basic 이용이 멈췄어요. 카드를 확인해 주세요.");
    // 차단에도 크레딧 모드가 붙는다(이미 차감된 문제용) — 새 문제의 402는 결제 실패 사유·문구를 쓴다.
    const access = await service.checkAiAccess(USER);
    expect(access).toMatchObject({
      allowed: false,
      reason: "payment_failed",
      mode: { kind: "credit", sufficient: false, denial: { reason: "payment_failed" } },
    });
  });

  it("구독 이력 조회 실패 + 크레딧 부족 → credits_exhausted", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await grant(9);
    const repo = billingRepo();
    repo.getLastPaidSubscription.mockRejectedValue(new Error("db down"));
    const result = await createEntitlementService({ repo, clock: () => NOW, credits }).getEntitlement(USER);
    expect(result.expiredReason).toBe("credits_exhausted");
    vi.restoreAllMocks();
  });

  it("계정이 없으면 기존 사유(trial_ended)", async () => {
    const service = createEntitlementService({ repo: billingRepo(), clock: () => NOW, credits });
    const result = await service.getEntitlement(USER);
    expect(result.decision.state).toBe("expired");
    expect(result.expiredReason).toBe("trial_ended");
  });

  it("Basic·체험 사용자는 크레딧을 읽지 않는다", async () => {
    await grant(100);
    const basic = createEntitlementService({
      repo: billingRepo({ subscriptions: [{ provider: "toss", status: "active", currentPeriodEnd: kst("2027-02-01T00:00") }] }),
      clock: () => NOW,
      credits,
    });
    expect((await basic.getEntitlement(USER)).decision.state).toBe("basic_active");
    const trial = createEntitlementService({ repo: billingRepo({ trialEndsAt: kst("2027-01-12T00:00") }), clock: () => NOW, credits });
    expect((await trial.getEntitlement(USER)).decision.state).toBe("trial");
    expect(credits.calls.getCreditSettings ?? 0).toBe(0);
    expect(credits.calls.getAccountBalance ?? 0).toBe(0);
  });

  it("스위치 off면 잔액을 읽지 않고 기존 판정과 같다", async () => {
    await grant(100);
    credits.settings = { ...credits.settings, enabled: false };
    const withCredits = await createEntitlementService({ repo: billingRepo(), clock: () => NOW, credits }).getEntitlement(USER);
    const without = await createEntitlementService({ repo: billingRepo(), clock: () => NOW }).getEntitlement(USER);
    expect(withCredits.decision).toEqual(without.decision);
    expect(withCredits.expiredReason).toBe(without.expiredReason);
    expect(withCredits.notice).toEqual(without.notice);
    expect(credits.calls.getAccountBalance ?? 0).toBe(0);
  });
});

describe("checkAiAccess — credit mode", () => {
  it("credit → allowed + mode(sufficient)", async () => {
    await grant(30);
    const access = await createEntitlementService({ repo: billingRepo(), clock: () => NOW, credits }).checkAiAccess(USER);
    expect(access).toMatchObject({ allowed: true, mode: { kind: "credit", userId: USER.id, balance: 30, sufficient: true } });
  });

  it("credits_exhausted → 차단 + mode(sufficient false) — 문제 단위 라우트가 이미 차감된 문제를 위해 쓴다", async () => {
    await grant(5);
    const access = await createEntitlementService({ repo: billingRepo(), clock: () => NOW, credits }).checkAiAccess(USER);
    expect(access).toMatchObject({ allowed: false, reason: "credits_exhausted", mode: { kind: "credit", sufficient: false, balance: 5 } });
  });

  it("스위치 off·계정 없음 차단에는 mode가 없다(기존 응답과 같다)", async () => {
    const access = await createEntitlementService({ repo: billingRepo(), clock: () => NOW, credits }).checkAiAccess(USER);
    expect(access).toEqual({ allowed: false, reason: "trial_ended", message: "무료 체험이 종료되었어요. Basic으로 학습을 이어가세요." });
  });

  it("잔액 조회 오류는 던진다(requireEntitlement가 O2로 허용)", async () => {
    credits.failures.getAccountBalance = new Error("db down");
    await expect(createEntitlementService({ repo: billingRepo(), clock: () => NOW, credits }).checkAiAccess(USER)).rejects.toThrow("db down");
  });
});
