import type { SupabaseClient } from "@supabase/supabase-js";
import { DEFAULT_CREDIT_SETTINGS, type CreditSettings } from "../../modules/billing/credits/creditSettings";
import { getSupabaseServerClient } from "../supabase/client";
import { isMissingSchemaError } from "./billingRepository";

/**
 * 선불 크레딧 저장소(C1). 잔액을 바꾸는 일은 모두 plpgsql RPC(`credit_*`, service_role만 실행) 한 번으로 한다 — RPC가
 * `credit_accounts` 행을 잠그고 한 트랜잭션에서 lot·차감·원장을 함께 바꾼다(`supabase/migrations/20270126000000_billing_credits.sql`).
 *
 * - 설정(`getCreditSettings`): `billing_settings`의 크레딧 컬럼만 따로 읽는다(60초 캐시). 컬럼이 없으면(SQL 적용 전) 스위치 off.
 *   일시 오류면 직전 값(없으면 기본값 = off)을 쓴다.
 * - 조회(잔액·충전권·계보): 테이블이 없으면 빈 값. 다른 오류는 던진다 — 호출 측이 허용 + 로그로 흡수한다(O2·DC-6).
 * - RPC 오류는 던진다 — 차감 서비스가 허용 + `[billing-alert]`로 흡수한다(DC-6).
 */

export interface CreditAccountBalance {
  /** credit_accounts 행이 있는지(한 번이라도 지급받았는지). */
  hasAccount: boolean;
  /** 지금 쓸 수 있는 잔액(예약 중 제외). */
  balance: number;
}

/** 사용 내역용 원장 한 행(증감이 0이 아닌 행만). */
export interface CreditLedgerRow {
  id: string;
  entryType: string;
  delta: number;
  balanceAfter: number;
  /** DB가 준 그대로의 시각 문자열(다음 페이지 기준으로 다시 쓴다). */
  createdAt: string;
}

/** 원장 페이지 기준: 이 행보다 앞선(더 오래된) 행부터. */
export interface CreditLedgerCursor {
  createdAt: string;
  id: string;
}

export interface CreditBalanceDetail extends CreditAccountBalance {
  paid: number;
  bonus: number;
}

export interface CreditPackRecord {
  id: string;
  name: string;
  amount: number;
  credits: number;
  bonusCredits: number;
  appleProductId: string | null;
  sortOrder: number;
}

export interface CreditHoldInput {
  userId: string;
  /** 원본(root) 문제 id. 같은 키는 한 번만 차감된다. */
  chargeKey: string;
  credits: number;
  /** 이번 요청의 문제 id(재열람이면 원본과 다르다). 기록용. */
  problemId: string;
  route: string;
  ttlSeconds: number;
}

export type CreditHoldOutcome =
  | { outcome: "held"; chargeId: string; balance: number }
  | { outcome: "joined"; chargeId: string }
  | { outcome: "already_charged"; chargeId: string }
  | { outcome: "insufficient"; balance: number };

export type CreditCommitOutcome = "committed" | "already_committed" | "released" | "not_found";
export type CreditReleaseOutcome = "released" | "not_held" | "not_found";

export interface CreditGrantInput {
  userId: string;
  paid: number;
  bonus: number;
  idempotencyKey: string;
  source: "toss" | "apple" | "admin";
  ref?: string | null;
  expiresAt?: Date | null;
}

export type CreditGrantOutcome = { outcome: "granted" | "duplicate"; balance: number };

export interface CreditAdminAdjustInput {
  userId: string;
  /** 양수 지급, 음수 회수. 0 불가. */
  delta: number;
  kind: "paid" | "bonus";
  idempotencyKey: string;
  reason: string;
  actor?: string | null;
}

export type CreditAdminAdjustOutcome = { outcome: "granted" | "revoked" | "duplicate" | "insufficient"; balance: number };

export interface CreditRepository {
  getCreditSettings(): Promise<CreditSettings>;
  getAccountBalance(userId: string): Promise<CreditAccountBalance>;
  getBalanceDetail(userId: string): Promise<CreditBalanceDetail>;
  listActivePacks(): Promise<CreditPackRecord[]>;
  hold(input: CreditHoldInput): Promise<CreditHoldOutcome>;
  commit(chargeId: string): Promise<CreditCommitOutcome>;
  release(chargeId: string, reason: string): Promise<CreditReleaseOutcome>;
  /** 기한 지난 예약 반환. 반환한 건수. */
  sweepHolds(limit: number): Promise<number>;
  /** 이용 기간(결제일부터 1년)이 지난 lot의 남은 크레딧을 소멸시킨다(원장 `expire`). 정리한 lot 수. */
  expireLots(limit: number): Promise<number>;
  /** 같은 원본 문제에 예약·확정된 차감이 있는지. */
  hasActiveCharge(userId: string, chargeKey: string): Promise<boolean>;
  /** 후속 질문 수 +1(상한 안이면 true) / −1(실패한 질문 되돌림, 항상 true). */
  countChat(chargeId: string, delta: 1 | -1, limit: number | null): Promise<boolean>;
  /** 차감 없는 인식 하루 횟수 +1. 상한 안이면 true. */
  takePrecall(userId: string, kstDay: string, limit: number): Promise<boolean>;
  /** 지급(C2 토스 충전이 재사용한다). 같은 멱등 키는 한 번만 반영된다. */
  grant(input: CreditGrantInput): Promise<CreditGrantOutcome>;
  adminAdjust(input: CreditAdminAdjustInput): Promise<CreditAdminAdjustOutcome>;
  /** 재열람 계보: problems.source_problem_id(원본 id). 없거나 컬럼이 없으면 null. */
  getSourceProblemId(problemId: string): Promise<string | null>;
  /** 사용 내역: 이 회원의 증감 있는 원장 행을 최신순으로 `limit`개까지. 표가 없으면 빈 배열. */
  listLedger(userId: string, input: { before: CreditLedgerCursor | null; limit: number }): Promise<CreditLedgerRow[]>;
}

export const CREDIT_SETTINGS_TTL_MS = 60_000;

function asRow(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function str(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function int(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function requireStr(value: unknown, field: string): string {
  const s = str(value);
  if (s === null) throw new Error(`credit RPC 응답에 ${field}가 없습니다`);
  return s;
}

/** 크레딧 설정 행 해석. 필수 값이 이상하면 null(호출 측이 기본값 = off를 쓴다). */
export function parseCreditSettingsRow(row: Record<string, unknown>): CreditSettings | null {
  const enabled = row["credits_enabled"];
  const creditsPerProblem = int(row["credits_per_problem"]);
  const wonPerCredit = int(row["won_per_credit"]);
  const holdTtlSeconds = int(row["hold_ttl_seconds"]);
  const chatLimit = row["chat_limit_per_problem"];
  const precallLimit = row["uncharged_precall_daily_limit"];
  if (
    typeof enabled !== "boolean" ||
    creditsPerProblem === null ||
    creditsPerProblem <= 0 ||
    wonPerCredit === null ||
    wonPerCredit <= 0 ||
    holdTtlSeconds === null ||
    holdTtlSeconds <= 0
  ) {
    return null;
  }
  const optionalLimit = (value: unknown): number | null => {
    const n = int(value);
    return n !== null && n > 0 ? n : null;
  };
  return {
    enabled,
    creditsPerProblem,
    wonPerCredit,
    holdTtlSeconds,
    chatLimitPerProblem: optionalLimit(chatLimit),
    unchargedPrecallDailyLimit: optionalLimit(precallLimit),
  };
}

/** RPC 함수가 없다(C1 SQL 적용 전): PostgREST PGRST202, Postgres 42883. */
const MISSING_FUNCTION_CODES: ReadonlySet<string> = new Set(["PGRST202", "42883"]);

export function isMissingFunctionError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && MISSING_FUNCTION_CODES.has(code);
}

const HOLD_OUTCOMES = new Set(["held", "joined", "already_charged", "insufficient"]);

export function parseHoldResponse(data: unknown): CreditHoldOutcome {
  const row = asRow(data);
  const outcome = row["outcome"];
  if (typeof outcome !== "string" || !HOLD_OUTCOMES.has(outcome)) throw new Error("credit_hold 응답 형식이 올바르지 않습니다");
  if (outcome === "insufficient") return { outcome, balance: int(row["balance"]) ?? 0 };
  const chargeId = requireStr(row["charge_id"], "charge_id");
  if (outcome === "held") return { outcome, chargeId, balance: int(row["balance"]) ?? 0 };
  return outcome === "joined" ? { outcome, chargeId } : { outcome: "already_charged", chargeId };
}

export interface CreditRepositoryOptions {
  settingsTtlMs?: number;
  nowMs?: () => number;
}

export function createCreditRepository(
  getClient: () => SupabaseClient,
  { settingsTtlMs = CREDIT_SETTINGS_TTL_MS, nowMs = () => Date.now() }: CreditRepositoryOptions = {},
): CreditRepository {
  let cached: { settings: CreditSettings; loadedAt: number } | null = null;
  let inFlight: Promise<CreditSettings> | null = null;
  let warnedMissing = false;
  let warnedMissingSweep = false;
  let warnedMissingExpire = false;

  async function loadSettings(): Promise<CreditSettings> {
    const previous = cached?.settings ?? DEFAULT_CREDIT_SETTINGS;
    try {
      const { data, error } = await getClient()
        .from("billing_settings")
        .select("credits_enabled,credits_per_problem,won_per_credit,hold_ttl_seconds,chat_limit_per_problem,uncharged_precall_daily_limit")
        .eq("id", true)
        .maybeSingle();
      if (error) {
        if (isMissingSchemaError(error)) {
          if (!warnedMissing) {
            warnedMissing = true;
            console.warn("[creditRepository] 크레딧 설정 컬럼이 없어 크레딧을 끕니다(C1 SQL 적용 전).");
          }
          return DEFAULT_CREDIT_SETTINGS;
        }
        console.error("[creditRepository] 크레딧 설정 조회 실패 — 직전 값을 씁니다", (error as { code?: unknown }).code);
        return previous;
      }
      if (!data) return DEFAULT_CREDIT_SETTINGS;
      const parsed = parseCreditSettingsRow(asRow(data));
      if (!parsed) {
        console.error("[creditRepository] 크레딧 설정 값이 올바르지 않아 크레딧을 끕니다");
        return DEFAULT_CREDIT_SETTINGS;
      }
      return parsed;
    } catch (error) {
      console.error("[creditRepository] 크레딧 설정 조회 중 예외 — 직전 값을 씁니다", error instanceof Error ? error.message : "unknown");
      return previous;
    }
  }

  async function rpc(name: string, args: Record<string, unknown>): Promise<unknown> {
    const response = await getClient().rpc(name, args);
    if (response.error) throw response.error;
    return response.data as unknown;
  }

  async function readAccount(userId: string): Promise<CreditAccountBalance & { accountId: string | null }> {
    const { data, error } = await getClient().from("credit_accounts").select("id,balance").eq("user_id", userId).maybeSingle();
    if (error) {
      if (isMissingSchemaError(error)) return { hasAccount: false, balance: 0, accountId: null };
      throw error;
    }
    if (!data) return { hasAccount: false, balance: 0, accountId: null };
    const row = asRow(data);
    return { hasAccount: true, balance: int(row["balance"]) ?? 0, accountId: str(row["id"]) };
  }

  return {
    async getCreditSettings() {
      if (cached && nowMs() - cached.loadedAt < settingsTtlMs) return cached.settings;
      inFlight ??= loadSettings()
        .then((settings) => {
          cached = { settings, loadedAt: nowMs() };
          return settings;
        })
        .finally(() => {
          inFlight = null;
        });
      return inFlight;
    },

    async getAccountBalance(userId) {
      const { hasAccount, balance } = await readAccount(userId);
      return { hasAccount, balance };
    },

    async getBalanceDetail(userId) {
      const account = await readAccount(userId);
      if (!account.accountId) return { hasAccount: account.hasAccount, balance: account.balance, paid: 0, bonus: 0 };
      const { data, error } = await getClient()
        .from("credit_lots")
        .select("kind,remaining_credits,expires_at")
        .eq("account_id", account.accountId)
        .gt("remaining_credits", 0);
      if (error) {
        if (isMissingSchemaError(error)) return { hasAccount: account.hasAccount, balance: account.balance, paid: 0, bonus: 0 };
        throw error;
      }
      let paid = 0;
      let bonus = 0;
      const now = nowMs();
      for (const raw of Array.isArray(data) ? (data as unknown[]) : []) {
        const row = asRow(raw);
        const remaining = int(row["remaining_credits"]) ?? 0;
        const expiresAt = str(row["expires_at"]);
        if (expiresAt && new Date(expiresAt).getTime() <= now) continue;
        if (row["kind"] === "paid") paid += remaining;
        else if (row["kind"] === "bonus") bonus += remaining;
      }
      return { hasAccount: account.hasAccount, balance: account.balance, paid, bonus };
    },

    async listActivePacks() {
      const { data, error } = await getClient()
        .from("credit_packs")
        .select("id,name,amount,credits,bonus_credits,apple_product_id,sort_order")
        .eq("is_active", true)
        .order("sort_order", { ascending: true });
      if (error) {
        if (isMissingSchemaError(error)) return [];
        throw error;
      }
      const packs: CreditPackRecord[] = [];
      for (const raw of Array.isArray(data) ? (data as unknown[]) : []) {
        const row = asRow(raw);
        const id = str(row["id"]);
        const name = str(row["name"]);
        const amount = int(row["amount"]);
        const credits = int(row["credits"]);
        if (!id || !name || amount === null || credits === null) continue;
        packs.push({
          id,
          name,
          amount,
          credits,
          bonusCredits: int(row["bonus_credits"]) ?? 0,
          appleProductId: str(row["apple_product_id"]),
          sortOrder: int(row["sort_order"]) ?? 0,
        });
      }
      return packs;
    },

    async hold(input) {
      return parseHoldResponse(
        await rpc("credit_hold", {
          p_user: input.userId,
          p_charge_key: input.chargeKey,
          p_credits: input.credits,
          p_problem_id: input.problemId,
          p_route: input.route,
          p_ttl_seconds: input.ttlSeconds,
        }),
      );
    },

    async commit(chargeId) {
      const outcome = asRow(await rpc("credit_commit", { p_charge_id: chargeId }))["outcome"];
      if (outcome === "committed" || outcome === "already_committed" || outcome === "released" || outcome === "not_found") return outcome;
      throw new Error("credit_commit 응답 형식이 올바르지 않습니다");
    },

    async release(chargeId, reason) {
      const outcome = asRow(await rpc("credit_release", { p_charge_id: chargeId, p_reason: reason }))["outcome"];
      if (outcome === "released" || outcome === "not_held" || outcome === "not_found") return outcome;
      throw new Error("credit_release 응답 형식이 올바르지 않습니다");
    },

    async sweepHolds(limit) {
      try {
        return int(asRow(await rpc("credit_sweep_holds", { p_limit: limit }))["released"]) ?? 0;
      } catch (error) {
        // API가 SQL보다 먼저 배포됐다(함수 없음): 반환할 예약도 없으므로 0건 — tick마다 job_failed를 내지 않는다.
        if (isMissingFunctionError(error) || isMissingSchemaError(error)) {
          if (!warnedMissingSweep) {
            warnedMissingSweep = true;
            console.warn("[creditRepository] credit_sweep_holds가 없어 예약 반환을 건너뜁니다(C1 SQL 적용 전).");
          }
          return 0;
        }
        throw error;
      }
    },

    async expireLots(limit) {
      try {
        return int(asRow(await rpc("credit_expire_lots", { p_limit: limit }))["expired_lots"]) ?? 0;
      } catch (error) {
        // API가 만료 SQL보다 먼저 배포됐다: 만료일이 있는 lot도 없으므로 0건.
        if (isMissingFunctionError(error) || isMissingSchemaError(error)) {
          if (!warnedMissingExpire) {
            warnedMissingExpire = true;
            console.warn("[creditRepository] credit_expire_lots가 없어 크레딧 만료 정리를 건너뜁니다(만료 SQL 적용 전).");
          }
          return 0;
        }
        throw error;
      }
    },

    async hasActiveCharge(userId, chargeKey) {
      const { data, error } = await getClient()
        .from("credit_charges")
        .select("id")
        .eq("user_id", userId)
        .eq("charge_key", chargeKey)
        .in("status", ["held", "committed"])
        .limit(1);
      if (error) {
        if (isMissingSchemaError(error)) return false;
        throw error;
      }
      return Array.isArray(data) && data.length > 0;
    },

    async countChat(chargeId, delta, limit) {
      return asRow(await rpc("credit_chat_count", { p_charge_id: chargeId, p_delta: delta, p_limit: limit }))["allowed"] === true;
    },

    async takePrecall(userId, kstDay, limit) {
      return asRow(await rpc("credit_precall_take", { p_user: userId, p_day: kstDay, p_limit: limit }))["allowed"] === true;
    },

    async grant(input) {
      const row = asRow(
        await rpc("credit_grant", {
          p_user: input.userId,
          p_paid: input.paid,
          p_bonus: input.bonus,
          p_idempotency_key: input.idempotencyKey,
          p_source: input.source,
          p_ref: input.ref ?? null,
          p_expires_at: input.expiresAt ? input.expiresAt.toISOString() : null,
        }),
      );
      const outcome = row["outcome"];
      if (outcome !== "granted" && outcome !== "duplicate") throw new Error("credit_grant 응답 형식이 올바르지 않습니다");
      return { outcome, balance: int(row["balance"]) ?? 0 };
    },

    async adminAdjust(input) {
      const row = asRow(
        await rpc("credit_admin_adjust", {
          p_user: input.userId,
          p_delta: input.delta,
          p_kind: input.kind,
          p_idempotency_key: input.idempotencyKey,
          p_reason: input.reason,
          p_actor: input.actor ?? null,
        }),
      );
      const outcome = row["outcome"];
      if (outcome !== "granted" && outcome !== "revoked" && outcome !== "duplicate" && outcome !== "insufficient") {
        throw new Error("credit_admin_adjust 응답 형식이 올바르지 않습니다");
      }
      return { outcome, balance: int(row["balance"]) ?? 0 };
    },

    async getSourceProblemId(problemId) {
      try {
        const { data, error } = await getClient().from("problems").select("source_problem_id").eq("id", problemId).maybeSingle();
        if (error) {
          if (!isMissingSchemaError(error)) console.error("[creditRepository] 재열람 계보 조회 실패", (error as { code?: unknown }).code);
          return null;
        }
        return data ? str(asRow(data)["source_problem_id"]) : null;
      } catch (error) {
        console.error("[creditRepository] 재열람 계보 조회 중 예외", error instanceof Error ? error.message : "unknown");
        return null;
      }
    },
    async listLedger(userId, { before, limit }) {
      let query = getClient()
        .from("credit_ledger")
        .select("id,entry_type,delta,balance_after,created_at")
        .eq("user_id", userId)
        .neq("delta", 0)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(limit);
      if (before) {
        // 같은 시각 행은 id로 이어 붙인다. 시각 문자열에 `:`·`+`가 있어 큰따옴표로 감싼다.
        query = query.or(`created_at.lt."${before.createdAt}",and(created_at.eq."${before.createdAt}",id.lt.${before.id})`);
      }
      const { data, error } = await query;
      if (error) {
        if (isMissingSchemaError(error)) return [];
        throw error;
      }
      const rows: CreditLedgerRow[] = [];
      for (const raw of Array.isArray(data) ? (data as unknown[]) : []) {
        const row = asRow(raw);
        const id = str(row["id"]);
        const createdAt = str(row["created_at"]);
        const entryType = str(row["entry_type"]);
        if (!id || !createdAt || !entryType) continue;
        rows.push({ id, entryType, delta: int(row["delta"]) ?? 0, balanceAfter: int(row["balance_after"]) ?? 0, createdAt });
      }
      return rows;
    },
  };
}

/**
 * 운영 기본 인스턴스. **`activateCreditDatabase()` 전에는 DB를 읽지 않는다** — `createApp()`만 쓰는 테스트·스크립트에서는
 * 크레딧 스위치 off(기본값)이고 Supabase를 부르지 않는다(기존 저장 경로의 Supabase 호출 목록이 바뀌지 않는다).
 * server.ts가 기동 시 한 번 부른다.
 */
let databaseActive = false;
let defaultRepository: CreditRepository | undefined;

export function activateCreditDatabase(): void {
  databaseActive = true;
}

function getDefault(): CreditRepository {
  defaultRepository ??= createCreditRepository(getSupabaseServerClient);
  return defaultRepository;
}

/** 비활성 상태에서 쓰기 RPC를 부르면 거부한다(크레딧 스위치가 off라 운영 경로에서는 부르지 않는다). */
function inactiveError(method: string): Error {
  return new Error(`creditRepository.${method}: 크레딧 DB가 활성화되지 않았습니다`);
}

export const creditRepository: CreditRepository = {
  getCreditSettings: () => (databaseActive ? getDefault().getCreditSettings() : Promise.resolve(DEFAULT_CREDIT_SETTINGS)),
  getAccountBalance: (userId) => (databaseActive ? getDefault().getAccountBalance(userId) : Promise.resolve({ hasAccount: false, balance: 0 })),
  getBalanceDetail: (userId) =>
    databaseActive ? getDefault().getBalanceDetail(userId) : Promise.resolve({ hasAccount: false, balance: 0, paid: 0, bonus: 0 }),
  listActivePacks: () => (databaseActive ? getDefault().listActivePacks() : Promise.resolve([])),
  hold: (input) => (databaseActive ? getDefault().hold(input) : Promise.reject(inactiveError("hold"))),
  commit: (chargeId) => (databaseActive ? getDefault().commit(chargeId) : Promise.reject(inactiveError("commit"))),
  release: (chargeId, reason) => (databaseActive ? getDefault().release(chargeId, reason) : Promise.reject(inactiveError("release"))),
  sweepHolds: (limit) => (databaseActive ? getDefault().sweepHolds(limit) : Promise.resolve(0)),
  expireLots: (limit) => (databaseActive ? getDefault().expireLots(limit) : Promise.resolve(0)),
  hasActiveCharge: (userId, chargeKey) => (databaseActive ? getDefault().hasActiveCharge(userId, chargeKey) : Promise.resolve(false)),
  countChat: (chargeId, delta, limit) => (databaseActive ? getDefault().countChat(chargeId, delta, limit) : Promise.resolve(true)),
  takePrecall: (userId, kstDay, limit) => (databaseActive ? getDefault().takePrecall(userId, kstDay, limit) : Promise.resolve(true)),
  grant: (input) => (databaseActive ? getDefault().grant(input) : Promise.reject(inactiveError("grant"))),
  adminAdjust: (input) => (databaseActive ? getDefault().adminAdjust(input) : Promise.reject(inactiveError("adminAdjust"))),
  getSourceProblemId: (problemId) => (databaseActive ? getDefault().getSourceProblemId(problemId) : Promise.resolve(null)),
  listLedger: (userId, input) => (databaseActive ? getDefault().listLedger(userId, input) : Promise.resolve([])),
};
