/**
 * 토스 가맹 심사 계정 — 무료 운영 중에도 충전한 크레딧이 실제로 차감되는지(테스트 키일 때만).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BillingRepository } from "../../infrastructure/persistence/billingRepository";
import { FakeCreditRepository } from "../../test-support/fakeCreditRepository";
import { kst } from "../../test-support/billingFixtures";
import { DEFAULT_BILLING_SETTINGS } from "./billingSettings";
import { createEntitlementService } from "./getEntitlement";

const REVIEWER = { id: "22222222-2222-4222-8222-222222222222", createdAt: kst("2026-10-01T00:00").toISOString() };
const MEMBER = { id: "33333333-3333-4333-8333-333333333333", createdAt: kst("2026-10-01T00:00").toISOString() };
const NOW = kst("2026-12-22T12:00");

function openPromoRepo(): BillingRepository {
  return {
    getSettings: vi.fn(() => Promise.resolve({ ...DEFAULT_BILLING_SETTINGS, paidModeEnabled: false })),
    getTrialEndsAt: vi.fn(() => Promise.resolve(null)),
    getOpenSubscriptions: vi.fn(() => Promise.resolve([])),
    getLastPaidSubscription: vi.fn(() => Promise.resolve(null)),
  };
}

let credits: FakeCreditRepository;

beforeEach(async () => {
  credits = new FakeCreditRepository();
  // 운영처럼 크레딧 스위치는 꺼져 있다 — 심사 예외는 스위치와 무관하게 동작해야 한다.
  credits.settings = { ...credits.settings, enabled: false };
  for (const user of [REVIEWER, MEMBER]) {
    await credits.grant({ userId: user.id, paid: 300, bonus: 20, idempotencyKey: `g-${user.id}`, source: "admin" });
  }
});

function service(testMode: boolean) {
  return createEntitlementService({ repo: openPromoRepo(), clock: () => NOW, credits, creditReview: { userIds: [REVIEWER.id], testMode } });
}

describe("무료 운영 중 심사 계정의 크레딧 차감", () => {
  it("테스트 키 + 심사 계정 + 잔액 충분 → 크레딧 모드(차감 대상)", async () => {
    const access = await service(true).checkAiAccess(REVIEWER);
    expect(access).toMatchObject({ allowed: true, mode: { kind: "credit", userId: REVIEWER.id, balance: 320, sufficient: true } });
  });

  it("일반 회원은 무료 운영 그대로 — 크레딧을 읽지도 않는다", async () => {
    const access = await service(true).checkAiAccess(MEMBER);
    expect(access).toEqual({ allowed: true });
    expect(credits.calls.getAccountBalance ?? 0).toBe(0);
  });

  it("라이브 키면 심사 계정도 차감하지 않는다", async () => {
    expect(await service(false).checkAiAccess(REVIEWER)).toEqual({ allowed: true });
  });

  it("잔액이 문제당 차감액보다 적으면 무료 운영으로 허용(막지 않는다)", async () => {
    await credits.adminAdjust({ userId: REVIEWER.id, delta: -300, kind: "paid", reason: "t", idempotencyKey: "r1", actor: "t" });
    await credits.adminAdjust({ userId: REVIEWER.id, delta: -15, kind: "bonus", reason: "t", idempotencyKey: "r2", actor: "t" });
    expect(await service(true).checkAiAccess(REVIEWER)).toEqual({ allowed: true });
  });

  it("화면용 판정(getEntitlement)은 무료 운영 그대로", async () => {
    const result = await service(true).getEntitlement(REVIEWER);
    expect(result.decision.state).toBe("open_promo");
  });
});
