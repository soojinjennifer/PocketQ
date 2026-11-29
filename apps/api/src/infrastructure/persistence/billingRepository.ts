import type { SupabaseClient } from "@supabase/supabase-js";
import type { BillingProvider, SubscriptionStatus } from "shared-types";
import { DEFAULT_BILLING_SETTINGS, type BillingSettings } from "../../modules/billing/billingSettings";
import type { LastPaidSubscriptionSnapshot, SubscriptionSnapshot } from "../../modules/billing/entitlement";
import { getSupabaseServerClient } from "../supabase/client";

/**
 * 결제·구독 판정용 조회(L1_BILLING §3.4, 계획 C-8). 읽기만 한다 — 결제 테이블 쓰기는 Phase 2 이후.
 *
 * - `getSettings`: `billing_settings` 1행. 60초 캐시. 테이블·행이 없으면 코드 기본값(`DEFAULT_BILLING_SETTINGS`, 마이그레이션
 *   초기값과 같음)을 쓰고 경고를 1회만 남긴다. 일시 오류면 직전 값(없으면 기본값)을 쓰고 console.error.
 * - `getTrialEndsAt`: `profiles.trial_ends_at`(기존 컬럼만 읽는다 — 백필 전에도 동작). 행·테이블이 없으면 null.
 * - `getOpenSubscriptions`: 권한을 줄 수 있는 상태(active·cancel_scheduled·past_due)의 구독. 테이블이 없으면 [].
 * - `getLastPaidSubscription`(V-5): expired 사유용 마지막 유료 구독 1행(current_period_end 최신, null 행 제외). 없거나 스키마가 없으면 null.
 * 테이블 없음/컬럼 없음(PGRST205·42P01·PGRST204·42703) 외의 오류는 던진다 — 호출 측(requireEntitlement)이 허용 + 로그로 흡수한다(O2).
 */
export interface BillingRepository {
  getSettings(): Promise<BillingSettings>;
  getTrialEndsAt(userId: string): Promise<Date | null>;
  getOpenSubscriptions(userId: string): Promise<SubscriptionSnapshot[]>;
  /** expired 사유 판정용(V-5). 판정 결과가 expired일 때만 부른다. */
  getLastPaidSubscription(userId: string): Promise<LastPaidSubscriptionSnapshot | null>;
}

export const BILLING_SETTINGS_TTL_MS = 60_000;

const MISSING_SCHEMA_CODES: ReadonlySet<string> = new Set(["PGRST205", "42P01", "PGRST204", "42703"]);
const ENTITLING_STATUSES: readonly SubscriptionStatus[] = ["active", "cancel_scheduled", "past_due"];
/** 한 번이라도 결제가 된 구독 상태(incomplete 제외, V-5). */
const PAID_STATUSES: readonly SubscriptionStatus[] = ["active", "cancel_scheduled", "past_due", "expired", "refunded"];
const SUBSCRIPTION_STATUSES: readonly SubscriptionStatus[] = [
  "incomplete",
  "active",
  "cancel_scheduled",
  "past_due",
  "expired",
  "refunded",
];

export function isMissingSchemaError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && MISSING_SCHEMA_CODES.has(code);
}

function toDate(value: unknown): Date | null {
  if (typeof value !== "string" || value === "") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function toPositiveInt(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

function parseSettingsRow(row: Record<string, unknown>): BillingSettings | null {
  const openPromoStartAt = toDate(row["open_promo_start_at"]);
  const openPromoEndAt = toDate(row["open_promo_end_at"]);
  const trial7dEffectiveAt = toDate(row["trial_7d_effective_at"]);
  const trialDays = toPositiveInt(row["trial_days"]);
  const legacyTrialDays = toPositiveInt(row["legacy_trial_days"]);
  const paidModeEnabled = row["paid_mode_enabled"];
  const appleIapEnabled = row["apple_iap_enabled"];
  if (
    !openPromoStartAt ||
    !openPromoEndAt ||
    !trial7dEffectiveAt ||
    trialDays === null ||
    legacyTrialDays === null ||
    typeof paidModeEnabled !== "boolean" ||
    typeof appleIapEnabled !== "boolean"
  ) {
    return null;
  }
  return { openPromoStartAt, openPromoEndAt, paidModeEnabled, trialDays, legacyTrialDays, trial7dEffectiveAt, appleIapEnabled };
}

function isProvider(value: unknown): value is BillingProvider {
  return value === "toss" || value === "apple";
}

function isSubscriptionStatus(value: unknown): value is SubscriptionStatus {
  return typeof value === "string" && (SUBSCRIPTION_STATUSES as readonly string[]).includes(value);
}

export interface BillingRepositoryOptions {
  settingsTtlMs?: number;
  /** 캐시 만료 계산용 시계(ms). 테스트가 주입한다. */
  nowMs?: () => number;
}

export function createBillingRepository(
  getClient: () => SupabaseClient,
  { settingsTtlMs = BILLING_SETTINGS_TTL_MS, nowMs = () => Date.now() }: BillingRepositoryOptions = {},
): BillingRepository {
  let cached: { settings: BillingSettings; loadedAt: number } | null = null;
  let inFlight: Promise<BillingSettings> | null = null;
  let warnedMissing = false;

  async function loadSettings(): Promise<BillingSettings> {
    const previous = cached?.settings ?? DEFAULT_BILLING_SETTINGS;
    try {
      const { data, error } = await getClient()
        .from("billing_settings")
        .select(
          "open_promo_start_at,open_promo_end_at,paid_mode_enabled,trial_days,legacy_trial_days,trial_7d_effective_at,apple_iap_enabled",
        )
        .eq("id", true)
        .maybeSingle();
      if (error) {
        if (isMissingSchemaError(error)) {
          if (!warnedMissing) {
            warnedMissing = true;
            console.warn("[billingRepository] billing_settings 테이블이 없어 기본값을 씁니다(마이그레이션 적용 전).");
          }
          return DEFAULT_BILLING_SETTINGS;
        }
        console.error("[billingRepository] billing_settings 조회 실패 — 직전 값을 씁니다", error);
        return previous;
      }
      if (!data) {
        if (!warnedMissing) {
          warnedMissing = true;
          console.warn("[billingRepository] billing_settings 행이 없어 기본값을 씁니다.");
        }
        return DEFAULT_BILLING_SETTINGS;
      }
      const parsed = parseSettingsRow(data);
      if (!parsed) {
        console.error("[billingRepository] billing_settings 값이 올바르지 않아 기본값을 씁니다", data);
        return DEFAULT_BILLING_SETTINGS;
      }
      return parsed;
    } catch (error) {
      console.error("[billingRepository] billing_settings 조회 중 예외 — 직전 값을 씁니다", error);
      return previous;
    }
  }

  return {
    async getSettings() {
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

    async getTrialEndsAt(userId) {
      const { data, error } = await getClient().from("profiles").select("trial_ends_at").eq("id", userId).maybeSingle();
      if (error) {
        if (isMissingSchemaError(error)) return null;
        throw error;
      }
      if (!data) return null;
      return toDate((data as Record<string, unknown>)["trial_ends_at"]);
    },

    async getOpenSubscriptions(userId) {
      const { data, error } = await getClient()
        .from("subscriptions")
        .select("provider,status,current_period_end")
        .eq("user_id", userId)
        .in("status", [...ENTITLING_STATUSES]);
      if (error) {
        if (isMissingSchemaError(error)) return [];
        throw error;
      }
      const rows = Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
      const snapshots: SubscriptionSnapshot[] = [];
      for (const row of rows) {
        const provider = row["provider"];
        const status = row["status"];
        if (!isProvider(provider) || !isSubscriptionStatus(status)) continue;
        snapshots.push({ provider, status, currentPeriodEnd: toDate(row["current_period_end"]) });
      }
      return snapshots;
    },

    async getLastPaidSubscription(userId) {
      const { data, error } = await getClient()
        .from("subscriptions")
        .select(
          "provider,status,current_period_start,current_period_end,cancel_source,last_renewal_failed_at,refunded_at,apple_auto_renew",
        )
        .eq("user_id", userId)
        .in("status", [...PAID_STATUSES])
        // nulls last: 기간 끝이 있는 행이 하나라도 있으면 그 행이 먼저 온다. 첫 행이 null이면 기간 있는 유료 구독이 없다.
        .order("current_period_end", { ascending: false, nullsFirst: false })
        .limit(1);
      if (error) {
        if (isMissingSchemaError(error)) return null;
        throw error;
      }
      const rows = Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
      const row = rows[0];
      if (!row) return null;
      const provider = row["provider"];
      const status = row["status"];
      const currentPeriodEnd = toDate(row["current_period_end"]);
      if (!isProvider(provider) || !isSubscriptionStatus(status) || !currentPeriodEnd) return null;
      const cancelSource = row["cancel_source"];
      const appleAutoRenew = row["apple_auto_renew"];
      return {
        provider,
        status,
        currentPeriodStart: toDate(row["current_period_start"]),
        currentPeriodEnd,
        cancelSource: typeof cancelSource === "string" && cancelSource !== "" ? cancelSource : null,
        lastRenewalFailedAt: toDate(row["last_renewal_failed_at"]),
        refundedAt: toDate(row["refunded_at"]),
        appleAutoRenew: typeof appleAutoRenew === "boolean" ? appleAutoRenew : null,
      };
    },
  };
}

/**
 * 운영 기본 인스턴스. **`activateBillingDatabase()`를 부르기 전에는 DB를 읽지 않고 코드 기본값만 쓴다.**
 * `server.ts`가 기동 시 한 번 부른다. `createApp()`만 쓰는 테스트·스크립트는 Supabase 호출 없이 기존과 같은 동작
 * (기본값 = 유료 전환 off = 모두 open_promo)을 하므로, 기존 저장 경로의 Supabase 호출 목록 기준값이 바뀌지 않는다.
 * Supabase 클라이언트는 첫 사용 시점에 만든다(problemRepository와 같은 이유 — import만으로 앱 부트스트랩이 깨지지 않게).
 */
let databaseActive = false;
let defaultRepository: BillingRepository | undefined;

export function activateBillingDatabase(): void {
  databaseActive = true;
}

function getDefaultRepository(): BillingRepository {
  defaultRepository ??= createBillingRepository(getSupabaseServerClient);
  return defaultRepository;
}

export const billingRepository: BillingRepository = {
  getSettings() {
    return databaseActive ? getDefaultRepository().getSettings() : Promise.resolve(DEFAULT_BILLING_SETTINGS);
  },
  getTrialEndsAt(userId) {
    return databaseActive ? getDefaultRepository().getTrialEndsAt(userId) : Promise.resolve(null);
  },
  getOpenSubscriptions(userId) {
    return databaseActive ? getDefaultRepository().getOpenSubscriptions(userId) : Promise.resolve([]);
  },
  getLastPaidSubscription(userId) {
    return databaseActive ? getDefaultRepository().getLastPaidSubscription(userId) : Promise.resolve(null);
  },
};
