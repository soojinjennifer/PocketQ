import express, { type Express } from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { kst, PAID_SETTINGS } from "../../test-support/billingFixtures";
import { createFakeSupabase } from "../../test-support/fakeSupabase";

const getUserMock = vi.fn();

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ auth: { getUser: getUserMock } })),
}));

const { createBillingRouter } = await import("./billing.router");
const { createEntitlementService } = await import("./getEntitlement");
const { createBillingRepository } = await import("../../infrastructure/persistence/billingRepository");
const { errorHandler } = await import("../../middleware/error-handler");
type BillingRepository = import("../../infrastructure/persistence/billingRepository").BillingRepository;
type EntitlementService = import("./getEntitlement").EntitlementService;

const AUTH = { Authorization: "Bearer valid-token" };

function app(service: EntitlementService): Express {
  const instance = express();
  instance.use("/api", createBillingRouter(service));
  instance.use(errorHandler);
  return instance;
}

function repo(overrides: Partial<BillingRepository>): BillingRepository {
  return {
    getSettings: () => Promise.resolve(PAID_SETTINGS),
    getTrialEndsAt: () => Promise.resolve(null),
    getOpenSubscriptions: () => Promise.resolve([]),
    getLastPaidSubscription: () => Promise.resolve(null),
    ...overrides,
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
  getUserMock.mockReset();
  getUserMock.mockResolvedValue({
    data: { user: { id: "user-1", created_at: kst("2026-12-24T15:00").toISOString(), user_metadata: { grade: "M2" } } },
    error: null,
  });
});

describe("GET /api/billing/status", () => {
  it("인증이 없으면 401", async () => {
    const getEntitlement = vi.fn();
    const res = await request(app({ getEntitlement, canUseAi: vi.fn(), checkAiAccess: vi.fn() })).get("/api/billing/status");
    expect(res.status).toBe(401);
    expect(getEntitlement).not.toHaveBeenCalled();
  });

  it("E2 12/30 09:00 — trial, 내일 15:00 문구, 응답 형태", async () => {
    const service = createEntitlementService({
      repo: repo({ getTrialEndsAt: () => Promise.resolve(kst("2026-12-31T15:00")) }),
      clock: () => kst("2026-12-30T09:00"),
    });
    const res = await request(app(service)).get("/api/billing/status").set(AUTH);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      entitlement: "trial",
      canUseAi: true,
      freeAccessEndAt: "2026-12-31T06:00:00.000Z",
      trialEndsAt: "2026-12-31T06:00:00.000Z",
      openPromoEndAt: "2026-12-29T15:00:00.000Z",
      notice: { kind: "trial", message: "무료 체험이 내일 15:00에 끝나요" },
      subscription: null,
      serverNow: "2026-12-30T00:00:00.000Z",
      // 결제 Phase 2: 결제 열림 판정을 주지 않으면(1단계 구성) 닫힘.
      checkoutAvailable: false,
    });
  });

  it("만료 사용자도 조회할 수 있다(402가 아니다)", async () => {
    const service = createEntitlementService({
      repo: repo({ getTrialEndsAt: () => Promise.resolve(kst("2026-10-31T00:00")) }),
      clock: () => kst("2027-01-10T00:00"),
    });
    const res = await request(app(service)).get("/api/billing/status").set(AUTH);
    expect(res.status).toBe(200);
    expect(res.body.entitlement).toBe("expired");
    expect(res.body.canUseAi).toBe(false);
    expect(res.body.notice).toEqual({ kind: "expired", message: "무료 체험이 종료되었어요. Basic으로 학습을 이어가세요." });
    expect(res.body.expiredReason).toBe("trial_ended");
  });

  it.each([
    [
      "payment_failed(toss)",
      { provider: "toss", status: "past_due" },
      "payment_failed",
      "결제가 완료되지 않아 Basic 이용이 멈췄어요. 카드를 확인해 주세요.",
    ],
    [
      "payment_failed(apple)",
      { provider: "apple", status: "expired", appleAutoRenew: true },
      "payment_failed",
      "App Store 결제가 완료되지 않아 Basic 이용이 멈췄어요. 결제 수단을 확인해 주세요.",
    ],
    ["canceled", { provider: "toss", status: "expired", cancelSource: "user" }, "canceled", "Basic 구독 기간이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요."],
    [
      "refunded",
      { provider: "toss", status: "refunded", refundedAt: kst("2026-12-31T00:00") },
      "refunded",
      "환불이 처리되어 Basic 이용이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요.",
    ],
    ["ended", { provider: "toss", status: "expired" }, "ended", "Basic 구독 기간이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요."],
  ] as const)("V-5 사유별 notice — %s (kind는 expired 유지)", async (_label, last, reason, message) => {
    const service = createEntitlementService({
      repo: repo({
        getTrialEndsAt: () => Promise.resolve(kst("2026-10-31T00:00")),
        getLastPaidSubscription: () =>
          Promise.resolve({
            currentPeriodStart: kst("2026-12-01T00:00"),
            currentPeriodEnd: kst("2027-01-01T00:00"),
            cancelSource: null,
            lastRenewalFailedAt: null,
            refundedAt: null,
            appleAutoRenew: null,
            ...last,
          }),
      }),
      clock: () => kst("2027-01-10T00:00"),
    });
    const res = await request(app(service)).get("/api/billing/status").set(AUTH);
    expect(res.status).toBe(200);
    expect(res.body.entitlement).toBe("expired");
    expect(res.body.notice).toEqual({ kind: "expired", message });
    expect(res.body.expiredReason).toBe(reason);
  });

  it("V-5 사유 조회 실패 → 200, 중립 문구(ended)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const service = createEntitlementService({
      repo: repo({
        getTrialEndsAt: () => Promise.resolve(kst("2026-10-31T00:00")),
        getLastPaidSubscription: () => Promise.reject(new Error("db down")),
      }),
      clock: () => kst("2027-01-10T00:00"),
    });
    const res = await request(app(service)).get("/api/billing/status").set(AUTH);
    expect(res.status).toBe(200);
    expect(res.body.canUseAi).toBe(false);
    expect(res.body.notice).toEqual({ kind: "expired", message: "Basic 구독 기간이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요." });
    expect(res.body.expiredReason).toBe("ended");
  });

  it("Basic 구독(Apple) 중이면 notice null, subscription 표시", async () => {
    const service = createEntitlementService({
      repo: repo({
        getTrialEndsAt: () => Promise.resolve(kst("2026-10-31T00:00")),
        getOpenSubscriptions: () =>
          Promise.resolve([{ provider: "apple", status: "cancel_scheduled", currentPeriodEnd: kst("2027-02-01T00:00") }]),
      }),
      clock: () => kst("2027-01-10T00:00"),
    });
    const res = await request(app(service)).get("/api/billing/status").set(AUTH);
    expect(res.body.entitlement).toBe("basic_active");
    expect(res.body.notice).toBeNull();
    expect(res.body.subscription).toEqual({ provider: "apple", status: "cancel_scheduled", currentPeriodEnd: "2027-01-31T15:00:00.000Z" });
  });

  it("결제 테이블이 아직 없으면(마이그레이션 전) 기본값으로 open_promo", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fake = createFakeSupabase({ tables: {} });
    const service = createEntitlementService({
      repo: createBillingRepository(() => fake.client),
      clock: () => kst("2026-12-19T12:00"),
    });
    const res = await request(app(service)).get("/api/billing/status").set(AUTH);
    expect(res.status).toBe(200);
    expect(res.body.entitlement).toBe("open_promo");
    expect(res.body.canUseAi).toBe(true);
    // profiles 테이블도 없어 가입 시각(12/24 15:00, E2)으로 체험 종료(12/31 15:00)를 계산한다 — 체험이 더 늦어 체험 문구.
    expect(res.body.trialEndsAt).toBe("2026-12-31T06:00:00.000Z");
    expect(res.body.notice).toEqual({ kind: "trial", message: "무료 체험이 12일 남았어요" });
  });

  it("판정 조회가 실패하면 500(배너만 숨겨진다)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const service = createEntitlementService({
      repo: repo({ getTrialEndsAt: () => Promise.reject(new Error("db down")) }),
      clock: () => kst("2026-12-19T12:00"),
    });
    const res = await request(app(service)).get("/api/billing/status").set(AUTH);
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe("internal_error");
  });
});
