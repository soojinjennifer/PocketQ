/**
 * 선불 크레딧 C1 — Supabase 저장소: 설정 해석·RPC 인자·응답 해석·스키마 없음 처리.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_CREDIT_SETTINGS } from "../../modules/billing/credits/creditSettings";
import { createCreditRepository, creditRepository, parseCreditSettingsRow, parseHoldResponse } from "./creditRepository";

const SETTINGS_ROW = {
  credits_enabled: true,
  credits_per_problem: 10,
  won_per_credit: 100,
  hold_ttl_seconds: 1800,
  chat_limit_per_problem: null,
  uncharged_precall_daily_limit: 20,
};

function settingsClient(result: { data: unknown; error: unknown }) {
  const maybeSingle = vi.fn(() => Promise.resolve(result));
  const select = vi.fn(() => ({ eq: () => ({ maybeSingle }) }));
  const client = { from: vi.fn(() => ({ select })) } as unknown as SupabaseClient;
  return { client, select };
}

describe("parseCreditSettingsRow", () => {
  it("정상 행", () => {
    expect(parseCreditSettingsRow(SETTINGS_ROW)).toEqual({
      enabled: true,
      creditsPerProblem: 10,
      wonPerCredit: 100,
      holdTtlSeconds: 1800,
      chatLimitPerProblem: null,
      unchargedPrecallDailyLimit: 20,
    });
  });

  it("필수 값이 이상하면 null", () => {
    expect(parseCreditSettingsRow({ ...SETTINGS_ROW, credits_per_problem: 0 })).toBeNull();
    expect(parseCreditSettingsRow({ ...SETTINGS_ROW, credits_enabled: "true" })).toBeNull();
  });
});

describe("parseHoldResponse", () => {
  it("outcome별 해석", () => {
    expect(parseHoldResponse({ outcome: "held", charge_id: "c1", balance: 90 })).toEqual({ outcome: "held", chargeId: "c1", balance: 90 });
    expect(parseHoldResponse({ outcome: "joined", charge_id: "c1", balance: 0 })).toEqual({ outcome: "joined", chargeId: "c1" });
    expect(parseHoldResponse({ outcome: "already_charged", charge_id: "c1" })).toEqual({ outcome: "already_charged", chargeId: "c1" });
    expect(parseHoldResponse({ outcome: "insufficient", balance: 5 })).toEqual({ outcome: "insufficient", balance: 5 });
  });

  it("모르는 응답은 던진다(서비스가 허용 + 알림)", () => {
    expect(() => parseHoldResponse({ outcome: "weird" })).toThrow();
    expect(() => parseHoldResponse({ outcome: "held" })).toThrow();
  });
});

describe("createCreditRepository", () => {
  it("크레딧 설정 컬럼만 따로 읽고 60초 캐시한다", async () => {
    const { client, select } = settingsClient({ data: SETTINGS_ROW, error: null });
    let now = 0;
    const repo = createCreditRepository(() => client, { nowMs: () => now });
    expect((await repo.getCreditSettings()).enabled).toBe(true);
    await repo.getCreditSettings();
    expect(select).toHaveBeenCalledTimes(1);
    expect(select).toHaveBeenCalledWith(
      "credits_enabled,credits_per_problem,won_per_credit,hold_ttl_seconds,chat_limit_per_problem,uncharged_precall_daily_limit",
    );
    now = 60_001;
    await repo.getCreditSettings();
    expect(select).toHaveBeenCalledTimes(2);
  });

  it("컬럼이 없으면(SQL 적용 전) 스위치 off", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { client } = settingsClient({ data: null, error: { code: "42703" } });
    expect(await createCreditRepository(() => client).getCreditSettings()).toEqual(DEFAULT_CREDIT_SETTINGS);
    vi.restoreAllMocks();
  });

  it("hold RPC 인자", async () => {
    const rpc = vi.fn(() => Promise.resolve({ data: { outcome: "held", charge_id: "c1", balance: 90 }, error: null }));
    const repo = createCreditRepository(() => ({ rpc }) as unknown as SupabaseClient);
    await repo.hold({ userId: "u", chargeKey: "k", credits: 10, problemId: "p", route: "solve", ttlSeconds: 1800 });
    expect(rpc).toHaveBeenCalledWith("credit_hold", {
      p_user: "u",
      p_charge_key: "k",
      p_credits: 10,
      p_problem_id: "p",
      p_route: "solve",
      p_ttl_seconds: 1800,
    });
  });

  it.each(["PGRST202", "42883"])("예약 반환 함수가 없으면(%s, SQL 적용 전) 0건 — tick이 job_failed를 내지 않는다", async (code) => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const rpc = vi.fn(() => Promise.resolve({ data: null, error: { code, message: "function not found" } }));
    const repo = createCreditRepository(() => ({ rpc }) as unknown as SupabaseClient);
    await expect(repo.sweepHolds(200)).resolves.toBe(0);
    vi.restoreAllMocks();
  });

  it("예약 반환의 다른 오류는 던진다", async () => {
    const rpc = vi.fn(() => Promise.resolve({ data: null, error: { code: "57014", message: "timeout" } }));
    const repo = createCreditRepository(() => ({ rpc }) as unknown as SupabaseClient);
    await expect(repo.sweepHolds(200)).rejects.toMatchObject({ code: "57014" });
  });

  it("RPC 오류는 던진다", async () => {
    const rpc = vi.fn(() => Promise.resolve({ data: null, error: { code: "57014", message: "timeout" } }));
    const repo = createCreditRepository(() => ({ rpc }) as unknown as SupabaseClient);
    await expect(repo.commit("c1")).rejects.toMatchObject({ code: "57014" });
  });
});

describe("기본 인스턴스(DB 활성화 전)", () => {
  it("스위치 off·잔액 0·충전권 없음, 쓰기 RPC는 거부", async () => {
    expect(await creditRepository.getCreditSettings()).toEqual(DEFAULT_CREDIT_SETTINGS);
    expect(await creditRepository.getAccountBalance("u")).toEqual({ hasAccount: false, balance: 0 });
    expect(await creditRepository.listActivePacks()).toEqual([]);
    expect(await creditRepository.sweepHolds(10)).toBe(0);
    await expect(creditRepository.hold({ userId: "u", chargeKey: "k", credits: 10, problemId: "p", route: "solve", ttlSeconds: 60 })).rejects.toThrow();
  });
});
