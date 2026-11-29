import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_BILLING_SETTINGS } from "../../modules/billing/billingSettings";
import { createFakeSupabase, type FakeTableDef } from "../../test-support/fakeSupabase";
import { BILLING_SETTINGS_TTL_MS, billingRepository, createBillingRepository } from "./billingRepository";

const BILLING_TABLES: Record<string, FakeTableDef> = {
  billing_settings: {
    columns: [
      "id",
      "open_promo_start_at",
      "open_promo_end_at",
      "paid_mode_enabled",
      "trial_days",
      "legacy_trial_days",
      "trial_7d_effective_at",
      "apple_iap_enabled",
      "updated_at",
    ],
  },
  profiles: { columns: ["id", "plan", "trial_ends_at", "created_at"] },
  subscriptions: { columns: ["id", "user_id", "plan_id", "provider", "status", "current_period_end"] },
};

const SETTINGS_ROW = {
  id: true,
  open_promo_start_at: "2026-11-01T15:00:00+00:00",
  open_promo_end_at: "2027-01-14T15:00:00+00:00",
  paid_mode_enabled: true,
  trial_days: 7,
  legacy_trial_days: 30,
  trial_7d_effective_at: "2026-10-28T15:00:00+00:00",
  apple_iap_enabled: false,
};

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("getSettings", () => {
  it("행을 읽어 설정으로 바꾼다", async () => {
    const fake = createFakeSupabase({ tables: BILLING_TABLES, rows: { billing_settings: [SETTINGS_ROW] } });
    const settings = await createBillingRepository(() => fake.client).getSettings();
    expect(settings.paidModeEnabled).toBe(true);
    expect(settings.openPromoEndAt.toISOString()).toBe("2027-01-14T15:00:00.000Z");
  });

  it.each(["PGRST205", "42P01"] as const)("테이블 없음(%s)이면 기본값, 경고는 1회", async (code) => {
    const fake = createFakeSupabase({ tables: {}, missingTableCode: code });
    let now = 0;
    const repo = createBillingRepository(() => fake.client, { nowMs: () => now });
    expect(await repo.getSettings()).toEqual(DEFAULT_BILLING_SETTINGS);
    now += BILLING_SETTINGS_TTL_MS;
    expect(await repo.getSettings()).toEqual(DEFAULT_BILLING_SETTINGS);
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(console.error).not.toHaveBeenCalled();
  });

  it.each(["PGRST204", "42703"] as const)("컬럼 없음(%s)도 기본값", async (code) => {
    const fake = createFakeSupabase({ tables: BILLING_TABLES });
    fake.intercept(() => ({ data: null, error: { code, message: "missing column" } }));
    expect(await createBillingRepository(() => fake.client).getSettings()).toEqual(DEFAULT_BILLING_SETTINGS);
  });

  it("행이 없으면 기본값", async () => {
    const fake = createFakeSupabase({ tables: BILLING_TABLES });
    expect(await createBillingRepository(() => fake.client).getSettings()).toEqual(DEFAULT_BILLING_SETTINGS);
  });

  it("일반 오류면 직전 값을 유지하고 console.error", async () => {
    const fake = createFakeSupabase({ tables: BILLING_TABLES, rows: { billing_settings: [SETTINGS_ROW] } });
    let now = 0;
    const repo = createBillingRepository(() => fake.client, { nowMs: () => now });
    expect((await repo.getSettings()).paidModeEnabled).toBe(true);
    fake.intercept(() => ({ data: null, error: { code: "57014", message: "timeout" } }));
    now += BILLING_SETTINGS_TTL_MS;
    expect((await repo.getSettings()).paidModeEnabled).toBe(true);
    expect(console.error).toHaveBeenCalledTimes(1);
  });

  it("클라이언트 초기화가 던져도 기본값", async () => {
    const repo = createBillingRepository(() => {
      throw new Error("no env");
    });
    expect(await repo.getSettings()).toEqual(DEFAULT_BILLING_SETTINGS);
  });

  it("값이 올바르지 않으면 기본값", async () => {
    const fake = createFakeSupabase({
      tables: BILLING_TABLES,
      rows: { billing_settings: [{ ...SETTINGS_ROW, trial_days: 0 }] },
    });
    expect(await createBillingRepository(() => fake.client).getSettings()).toEqual(DEFAULT_BILLING_SETTINGS);
  });

  it("60초 동안 캐시하고, 지나면 다시 읽는다", async () => {
    const fake = createFakeSupabase({ tables: BILLING_TABLES, rows: { billing_settings: [SETTINGS_ROW] } });
    let now = 1_000;
    const repo = createBillingRepository(() => fake.client, { nowMs: () => now });
    await repo.getSettings();
    now += BILLING_SETTINGS_TTL_MS - 1;
    await repo.getSettings();
    expect(fake.calls).toHaveLength(1);
    fake.seed("billing_settings", [{ ...SETTINGS_ROW, paid_mode_enabled: false }]);
    now += 1;
    expect((await repo.getSettings()).paidModeEnabled).toBe(false);
    expect(fake.calls).toHaveLength(2);
  });

  it("동시에 불러도 한 번만 읽는다", async () => {
    const fake = createFakeSupabase({ tables: BILLING_TABLES, rows: { billing_settings: [SETTINGS_ROW] } });
    const repo = createBillingRepository(() => fake.client);
    await Promise.all([repo.getSettings(), repo.getSettings(), repo.getSettings()]);
    expect(fake.calls).toHaveLength(1);
  });
});

describe("getTrialEndsAt", () => {
  it("profiles.trial_ends_at만 읽는다(기존 컬럼)", async () => {
    const fake = createFakeSupabase({
      tables: BILLING_TABLES,
      rows: { profiles: [{ id: "user-1", plan: "trial", trial_ends_at: "2026-11-09T01:00:00+00:00" }] },
    });
    const repo = createBillingRepository(() => fake.client);
    expect((await repo.getTrialEndsAt("user-1"))?.toISOString()).toBe("2026-11-09T01:00:00.000Z");
    expect(fake.calls[0]?.ops).toEqual([
      { method: "select", args: ["trial_ends_at"] },
      { method: "eq", args: ["id", "user-1"] },
      { method: "maybeSingle", args: [] },
    ]);
  });

  it("행이 없으면 null", async () => {
    const fake = createFakeSupabase({ tables: BILLING_TABLES });
    expect(await createBillingRepository(() => fake.client).getTrialEndsAt("user-1")).toBeNull();
  });

  it("테이블이 없으면 null", async () => {
    const fake = createFakeSupabase({ tables: {} });
    expect(await createBillingRepository(() => fake.client).getTrialEndsAt("user-1")).toBeNull();
  });

  it("일반 오류는 던진다(호출 측이 허용 + 로그)", async () => {
    const fake = createFakeSupabase({ tables: BILLING_TABLES });
    fake.intercept(() => ({ data: null, error: { code: "57014", message: "timeout" } }));
    await expect(createBillingRepository(() => fake.client).getTrialEndsAt("user-1")).rejects.toMatchObject({ code: "57014" });
  });
});

describe("getOpenSubscriptions", () => {
  it("권한을 줄 수 있는 상태만, 결제사와 함께 돌려준다", async () => {
    const fake = createFakeSupabase({
      tables: BILLING_TABLES,
      rows: {
        subscriptions: [
          { id: "s1", user_id: "user-1", provider: "apple", status: "active", current_period_end: "2027-01-01T00:00:00+00:00" },
          { id: "s2", user_id: "user-1", provider: "toss", status: "expired", current_period_end: "2026-12-01T00:00:00+00:00" },
          { id: "s3", user_id: "user-2", provider: "toss", status: "active", current_period_end: "2027-01-01T00:00:00+00:00" },
        ],
      },
    });
    const result = await createBillingRepository(() => fake.client).getOpenSubscriptions("user-1");
    expect(result).toEqual([{ provider: "apple", status: "active", currentPeriodEnd: new Date("2027-01-01T00:00:00Z") }]);
  });

  it("테이블이 없으면 []", async () => {
    const fake = createFakeSupabase({ tables: {}, missingTableCode: "42P01" });
    expect(await createBillingRepository(() => fake.client).getOpenSubscriptions("user-1")).toEqual([]);
  });

  it("일반 오류는 던진다", async () => {
    const fake = createFakeSupabase({ tables: BILLING_TABLES });
    fake.intercept(() => ({ data: null, error: { code: "08006", message: "connection" } }));
    await expect(createBillingRepository(() => fake.client).getOpenSubscriptions("user-1")).rejects.toMatchObject({ code: "08006" });
  });
});

const SUBSCRIPTIONS_3A: FakeTableDef = {
  columns: [
    "id",
    "user_id",
    "plan_id",
    "provider",
    "status",
    "current_period_start",
    "current_period_end",
    "cancel_source",
    "last_renewal_failed_at",
    "refunded_at",
    "apple_auto_renew",
  ],
};

describe("getLastPaidSubscription(V-5)", () => {
  const tables = { ...BILLING_TABLES, subscriptions: SUBSCRIPTIONS_3A };

  it("유료 상태만, current_period_end 최신 1행 — 쿼리 모양(in·order nullsFirst false·limit 1)", async () => {
    const fake = createFakeSupabase({
      tables,
      rows: {
        subscriptions: [
          { id: "s1", user_id: "user-1", provider: "toss", status: "expired", current_period_start: "2026-11-01T00:00:00Z", current_period_end: "2026-12-01T00:00:00Z", cancel_source: null, last_renewal_failed_at: null, refunded_at: null, apple_auto_renew: null },
          { id: "s2", user_id: "user-1", provider: "apple", status: "expired", current_period_start: "2026-12-01T00:00:00Z", current_period_end: "2027-01-01T00:00:00Z", cancel_source: "app_store", last_renewal_failed_at: null, refunded_at: null, apple_auto_renew: false },
          { id: "s3", user_id: "user-1", provider: "toss", status: "incomplete", current_period_start: null, current_period_end: "2027-02-01T00:00:00Z", cancel_source: null, last_renewal_failed_at: null, refunded_at: null, apple_auto_renew: null },
          { id: "s4", user_id: "user-2", provider: "toss", status: "expired", current_period_start: null, current_period_end: "2027-03-01T00:00:00Z", cancel_source: null, last_renewal_failed_at: null, refunded_at: null, apple_auto_renew: null },
        ],
      },
    });
    const result = await createBillingRepository(() => fake.client).getLastPaidSubscription("user-1");
    expect(result).toEqual({
      provider: "apple",
      status: "expired",
      currentPeriodStart: new Date("2026-12-01T00:00:00Z"),
      currentPeriodEnd: new Date("2027-01-01T00:00:00Z"),
      cancelSource: "app_store",
      lastRenewalFailedAt: null,
      refundedAt: null,
      appleAutoRenew: false,
    });
    const ops = fake.calls[0]?.ops ?? [];
    expect(fake.calls[0]?.table).toBe("subscriptions");
    expect(ops.find((op) => op.method === "in")?.args).toEqual(["status", ["active", "cancel_scheduled", "past_due", "expired", "refunded"]]);
    expect(ops.find((op) => op.method === "order")?.args).toEqual(["current_period_end", { ascending: false, nullsFirst: false }]);
    expect(ops.find((op) => op.method === "limit")?.args).toEqual([1]);
  });

  it("환불 시각·갱신 실패 시각을 읽는다", async () => {
    const fake = createFakeSupabase({
      tables,
      rows: {
        subscriptions: [
          { id: "s1", user_id: "user-1", provider: "toss", status: "refunded", current_period_start: "2026-12-01T00:00:00Z", current_period_end: "2027-01-01T00:00:00Z", cancel_source: null, last_renewal_failed_at: "2026-12-02T00:00:00Z", refunded_at: "2026-12-05T00:00:00Z", apple_auto_renew: null },
        ],
      },
    });
    const result = await createBillingRepository(() => fake.client).getLastPaidSubscription("user-1");
    expect(result?.refundedAt).toEqual(new Date("2026-12-05T00:00:00Z"));
    expect(result?.lastRenewalFailedAt).toEqual(new Date("2026-12-02T00:00:00Z"));
  });

  it("행이 없으면 null", async () => {
    const fake = createFakeSupabase({ tables });
    expect(await createBillingRepository(() => fake.client).getLastPaidSubscription("user-1")).toBeNull();
  });

  it("첫 행의 current_period_end가 null이면(기간 있는 유료 구독 없음) null", async () => {
    const fake = createFakeSupabase({ tables });
    fake.intercept(() => ({
      data: [{ provider: "toss", status: "active", current_period_start: null, current_period_end: null, cancel_source: null, last_renewal_failed_at: null, refunded_at: null, apple_auto_renew: null }],
      error: null,
    }));
    expect(await createBillingRepository(() => fake.client).getLastPaidSubscription("user-1")).toBeNull();
  });

  it("3단계 컬럼이 없으면(42703) null", async () => {
    const fake = createFakeSupabase({ tables: BILLING_TABLES });
    expect(await createBillingRepository(() => fake.client).getLastPaidSubscription("user-1")).toBeNull();
  });

  it("테이블이 없거나 PGRST204면 null", async () => {
    const missing = createFakeSupabase({ tables: {} });
    expect(await createBillingRepository(() => missing.client).getLastPaidSubscription("user-1")).toBeNull();
    const fake = createFakeSupabase({ tables });
    fake.intercept(() => ({ data: null, error: { code: "PGRST204", message: "schema cache" } }));
    expect(await createBillingRepository(() => fake.client).getLastPaidSubscription("user-1")).toBeNull();
  });

  it("일시 오류는 던진다", async () => {
    const fake = createFakeSupabase({ tables });
    fake.intercept(() => ({ data: null, error: { code: "57014", message: "timeout" } }));
    await expect(createBillingRepository(() => fake.client).getLastPaidSubscription("user-1")).rejects.toMatchObject({ code: "57014" });
  });
});

describe("기본 인스턴스(activateBillingDatabase 전)", () => {
  it("DB를 읽지 않고 코드 기본값을 쓴다", async () => {
    expect(await billingRepository.getSettings()).toEqual(DEFAULT_BILLING_SETTINGS);
    expect(await billingRepository.getTrialEndsAt("user-1")).toBeNull();
    expect(await billingRepository.getOpenSubscriptions("user-1")).toEqual([]);
    expect(await billingRepository.getLastPaidSubscription("user-1")).toBeNull();
  });
});

describe("기본 인스턴스(activateBillingDatabase 후) — Stage QA MEDIUM-1", () => {
  it("Supabase를 실제로 조회한다(billing_settings·profiles·subscriptions)", async () => {
    vi.resetModules();
    const fake = createFakeSupabase({
      tables: BILLING_TABLES,
      rows: {
        billing_settings: [SETTINGS_ROW],
        profiles: [{ id: "user-1", plan: "trial", trial_ends_at: "2026-11-09T01:00:00+00:00" }],
      },
    });
    vi.doMock("../supabase/client", () => ({ getSupabaseServerClient: () => fake.client }));
    try {
      const fresh = await import("./billingRepository");
      expect(await fresh.billingRepository.getSettings()).toEqual(DEFAULT_BILLING_SETTINGS);
      expect(fake.calls).toHaveLength(0);

      fresh.activateBillingDatabase();
      expect((await fresh.billingRepository.getSettings()).paidModeEnabled).toBe(true);
      expect((await fresh.billingRepository.getTrialEndsAt("user-1"))?.toISOString()).toBe("2026-11-09T01:00:00.000Z");
      expect(await fresh.billingRepository.getOpenSubscriptions("user-1")).toEqual([]);
      expect(fake.calls.map((c) => c.table)).toEqual(["billing_settings", "profiles", "subscriptions"]);
    } finally {
      vi.doUnmock("../supabase/client");
      vi.resetModules();
    }
  });
});
