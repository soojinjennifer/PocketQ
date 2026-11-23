import { beforeEach, describe, expect, it, vi } from "vitest";
import { kst } from "../../test-support/billingFixtures";
import { createFakeSupabase, type FakeTableDef } from "../../test-support/fakeSupabase";
import { createBillingRepository } from "../../infrastructure/persistence/billingRepository";
import { createBillingCheckoutRepository } from "../../infrastructure/persistence/billingCheckoutRepository";
import {
  createCheckoutAvailability,
  evaluateCheckoutConfig,
  evaluateCheckoutSettings,
  type CheckoutEnvInput,
  type CheckoutSettings,
} from "./checkoutAvailability";

const KEY = Buffer.alloc(32, 3).toString("base64");
const ENV: CheckoutEnvInput = {
  enabled: true,
  secretKey: "test_sk_abcDEF123",
  clientKey: "test_ck_abcDEF123",
  liveKeysAllowed: false,
  encryptionKey: KEY,
  webOrigin: "https://pocketq.groundmoyo.com",
  nodeEnv: "production",
};
const OPEN: CheckoutSettings = {
  checkoutOpensAt: kst("2026-12-29T00:00"),
  paidTermsVersion: "v1.2",
  refundPolicyVersion: "r1",
  refundNotice: "환불 안내",
  refundPolicyUrl: null,
};

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("evaluateCheckoutConfig (env, Q-O1)", () => {
  it("모두 유효하면 열림(test 모드)", () => {
    const result = evaluateCheckoutConfig(ENV);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.config.mode).toBe("test");
      expect(result.config.webOrigin).toBe("https://pocketq.groundmoyo.com");
      expect(result.config.encryptionKey).toHaveLength(32);
    }
  });

  it.each<[string, Partial<CheckoutEnvInput>, string]>([
    ["스위치 off(기본)", { enabled: false }, "switch_off"],
    ["키 없음", { secretKey: "" }, "toss_keys_missing"],
    ["결제위젯 키(gsk)", { secretKey: "test_gsk_abc", clientKey: "test_gck_abc" }, "toss_keys_invalid"],
    ["test/live 섞임", { secretKey: "live_sk_abc" }, "toss_keys_invalid"],
    ["클라이언트·시크릿 자리 바뀜", { secretKey: "test_ck_abc", clientKey: "test_sk_abc" }, "toss_keys_invalid"],
    ["live 키 허용 안 됨", { secretKey: "live_sk_abc", clientKey: "live_ck_abc" }, "toss_live_keys_not_allowed"],
    ["암호화 키 16바이트", { encryptionKey: Buffer.alloc(16).toString("base64") }, "encryption_key_invalid"],
    ["origin에 경로", { webOrigin: "https://pocketq.groundmoyo.com/app" }, "web_origin_invalid"],
    ["origin 끝 슬래시", { webOrigin: "https://pocketq.groundmoyo.com/" }, "web_origin_invalid"],
    ["운영에서 http", { webOrigin: "http://pocketq.groundmoyo.com" }, "web_origin_invalid"],
    ["origin 없음", { webOrigin: "" }, "web_origin_invalid"],
  ])("%s → 닫힘", (_label, override, reason) => {
    expect(evaluateCheckoutConfig({ ...ENV, ...override })).toEqual({ ok: false, reason });
  });

  it("live 키는 TOSS_LIVE_KEYS_ALLOWED=true일 때만", () => {
    const result = evaluateCheckoutConfig({ ...ENV, secretKey: "live_sk_abc", clientKey: "live_ck_abc", liveKeysAllowed: true });
    expect(result.ok && result.config.mode).toBe("live");
  });

  it("개발 환경은 http origin 허용", () => {
    expect(evaluateCheckoutConfig({ ...ENV, nodeEnv: "development", webOrigin: "http://localhost:5173" }).ok).toBe(true);
  });
});

describe("evaluateCheckoutSettings (DB)", () => {
  const now = kst("2026-12-29T00:00");
  it("열 시각 정각부터 열림", () => {
    expect(evaluateCheckoutSettings(now, OPEN).ok).toBe(true);
    expect(evaluateCheckoutSettings(new Date(now.getTime() - 1), OPEN)).toEqual({ ok: false, reason: "not_open_yet" });
  });
  it.each<[string, CheckoutSettings | null, string]>([
    ["설정 없음(컬럼 없음)", null, "settings_unavailable"],
    ["opens_at null", { ...OPEN, checkoutOpensAt: null }, "opens_at_missing"],
    ["약관 버전 없음", { ...OPEN, paidTermsVersion: null }, "terms_missing"],
    ["환불 정책 버전 빈 값", { ...OPEN, refundPolicyVersion: "" }, "terms_missing"],
    ["환불 고지 공백", { ...OPEN, refundNotice: "  " }, "terms_missing"],
  ])("%s → 닫힘", (_label, settings, reason) => {
    expect(evaluateCheckoutSettings(now, settings)).toEqual({ ok: false, reason });
  });
});

describe("createCheckoutAvailability", () => {
  it("env가 닫혀 있으면 DB를 읽지 않는다", async () => {
    const loadSettings = vi.fn(() => Promise.resolve(OPEN));
    const availability = createCheckoutAvailability({ config: { ok: false, reason: "switch_off" }, loadSettings, clock: () => kst("2027-01-01T00:00") });
    expect(await availability.check()).toEqual({ open: false, reason: "switch_off" });
    expect(loadSettings).not.toHaveBeenCalled();
  });

  it("설정 조회가 던지면 닫힘(키 값은 로그에 없음)", async () => {
    const config = evaluateCheckoutConfig(ENV);
    const availability = createCheckoutAvailability({ config, loadSettings: () => Promise.reject(new Error("db down")), clock: () => kst("2027-01-01T00:00") });
    expect(await availability.check()).toEqual({ open: false, reason: "settings_unavailable" });
    const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(logged).not.toContain(ENV.secretKey);
  });
});

describe("F2 회귀 — 1단계 설정 조회는 바뀌지 않고, 2단계 컬럼은 따로 읽는다", () => {
  const PHASE1_COLUMNS = [
    "id",
    "open_promo_start_at",
    "open_promo_end_at",
    "paid_mode_enabled",
    "trial_days",
    "legacy_trial_days",
    "trial_7d_effective_at",
    "apple_iap_enabled",
    "updated_at",
  ];
  const PHASE2_COLUMNS = ["checkout_opens_at", "paid_terms_version", "refund_policy_version", "refund_notice", "refund_policy_url"];
  const ROW = {
    id: true,
    open_promo_start_at: "2026-11-01T15:00:00+00:00",
    open_promo_end_at: "2026-12-29T15:00:00+00:00",
    paid_mode_enabled: true,
    trial_days: 7,
    legacy_trial_days: 30,
    trial_7d_effective_at: "2026-10-28T15:00:00+00:00",
    apple_iap_enabled: false,
  };

  function tables(withPhase2: boolean): Record<string, FakeTableDef> {
    return { billing_settings: { columns: withPhase2 ? [...PHASE1_COLUMNS, ...PHASE2_COLUMNS] : PHASE1_COLUMNS } };
  }

  it("1단계 loadSettings select 문자열이 그대로다", async () => {
    const fake = createFakeSupabase({ tables: tables(true), rows: { billing_settings: [ROW] } });
    await createBillingRepository(() => fake.client).getSettings();
    const select = fake.calls[0]?.ops.find((op) => op.method === "select");
    expect(select?.args[0]).toBe(
      "open_promo_start_at,open_promo_end_at,paid_mode_enabled,trial_days,legacy_trial_days,trial_7d_effective_at,apple_iap_enabled",
    );
  });

  it("2단계 SQL 미적용 DB: 1단계 설정(paid_mode true)은 그대로 읽히고, 2단계 설정은 null(결제 닫힘)", async () => {
    const fake = createFakeSupabase({ tables: tables(false), rows: { billing_settings: [ROW] } });
    const phase1 = await createBillingRepository(() => fake.client).getSettings();
    expect(phase1.paidModeEnabled).toBe(true);
    const checkoutRepo = createBillingCheckoutRepository(() => fake.client);
    expect(await checkoutRepo.getCheckoutSettings()).toBeNull();
    const availability = createCheckoutAvailability({
      config: evaluateCheckoutConfig(ENV),
      loadSettings: () => checkoutRepo.getCheckoutSettings(),
      clock: () => kst("2027-01-01T00:00"),
    });
    expect(await availability.check()).toEqual({ open: false, reason: "settings_unavailable" });
  });

  it("2단계 SQL 적용 DB: 1단계 값 불변, 2단계 컬럼 null이면 닫힘, 채우면 열림", async () => {
    const fake = createFakeSupabase({ tables: tables(true), rows: { billing_settings: [{ ...ROW, checkout_opens_at: null }] } });
    expect((await createBillingRepository(() => fake.client).getSettings()).paidModeEnabled).toBe(true);
    let nowMs = 0;
    const repo = createBillingCheckoutRepository(() => fake.client, { nowMs: () => nowMs });
    const availability = createCheckoutAvailability({
      config: evaluateCheckoutConfig(ENV),
      loadSettings: () => repo.getCheckoutSettings(),
      clock: () => kst("2027-01-01T00:00"),
    });
    expect(await availability.check()).toEqual({ open: false, reason: "opens_at_missing" });

    fake.seed("billing_settings", [
      { ...ROW, checkout_opens_at: "2026-12-28T15:00:00+00:00", paid_terms_version: "v1.2", refund_policy_version: "r1", refund_notice: "환불", refund_policy_url: null },
    ]);
    // 60초 캐시
    expect((await availability.check()).open).toBe(false);
    nowMs += 60_000;
    expect((await availability.check()).open).toBe(true);
    const phase2Select = fake.calls.filter((call) => call.ops.some((op) => op.method === "select" && op.args[0] === PHASE2_COLUMNS.join(",")));
    expect(phase2Select.length).toBeGreaterThan(0);
  });
});

describe("TRUST_PROXY_HOPS 미설정 경고(QA MEDIUM-2)", () => {
  it("결제 env가 유효한데 미설정이면 1회만 경고, 설정됐거나 닫힘이면 경고 없음", async () => {
    const { warnIfTrustProxyMissing } = await import("./billingDeps");
    const open = evaluateCheckoutConfig(ENV);
    expect(warnIfTrustProxyMissing({ ok: false, reason: "switch_off" }, undefined)).toBe(false);
    expect(warnIfTrustProxyMissing(open, 1)).toBe(false);
    expect(warnIfTrustProxyMissing(open, undefined)).toBe(true);
    expect(warnIfTrustProxyMissing(open, undefined)).toBe(false);
    expect(vi.mocked(console.warn).mock.calls.join(" ")).toContain("TRUST_PROXY_HOPS");
    expect(vi.mocked(console.warn).mock.calls.join(" ")).not.toContain(ENV.secretKey);
  });
});
