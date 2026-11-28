import type { AppleTickResult } from "shared-types";
import type { AppleBillingRepository, AppleReconcileTarget } from "../../../infrastructure/persistence/appleBillingRepository";
import type { BillingOpsRepository } from "../../../infrastructure/persistence/billingOpsRepository";
import type { AppleConfigResult, AppleRuntimeConfig } from "../../../infrastructure/payments/apple/appleConfig";
import { AppleVerificationError } from "../../../infrastructure/payments/apple/applePorts";
import type { AppleClientsFactory } from "../../../infrastructure/payments/apple/resolveAppleClients";
import { billingAlert } from "../opsAlert";
import { errorSummary } from "./appleErrors";
import type { AppleNotificationService } from "./appleNotificationService";
import type { AppleSync } from "./appleSync";

/**
 * tick의 Apple 단계(계획 §5): ① 매 tick 알림 재처리(received·failed 재시도 시각 도래 + 잠금 TTL이 지난 processing)
 * ② 일 1회 전체 대사 — 진행 중 Apple 구독·최근 7일 안에 닫힌 Apple 구독·binding만 있고 구독이 없는 otid를 재조회해 반영하고,
 * 허용 환경마다 알림 이력(getNotificationHistory)을 끝까지 넘겨 놓친 알림을 채운다(L1 :529).
 * 일 1회 조건: 마지막 **성공**(last_result.succeededAt)이 20시간 이상 지났고 KST 04:00 이후, 마지막 시도가 30분 이상 지났다.
 * 일일 대사는 별도 lease(`billing_apple_daily`)로 실행하고 실패해도 lease는 푼다(성공 시각만 기록하지 않는다).
 * 시간 예산: Apple 단계 최대 120초, 알림 50건, 구독 100건. 남은 것은 다음 tick이 한다. Apple 단계 예외는 토스 단계에 영향이 없다(billingJobs step 격리).
 */

export const APPLE_DAILY_LEASE = "billing_apple_daily";
const DAILY_LEASE_TTL_SECONDS = 600;
const DAILY_INTERVAL_MS = 20 * 60 * 60 * 1000;
const DAILY_RETRY_SPACING_MS = 30 * 60 * 1000;
const DAILY_START_HOUR_KST = 4;
const RECENT_CLOSED_MS = 7 * 24 * 60 * 60 * 1000;
const HISTORY_OVERLAP_MS = 60 * 60 * 1000;
const HISTORY_MAX_LOOKBACK_MS = 180 * 24 * 60 * 60 * 1000;
const FIRST_HISTORY_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
export const APPLE_STEP_BUDGET_MS = 120_000;
export const APPLE_NOTIFICATION_BATCH = 50;
export const APPLE_SUBSCRIPTION_BATCH = 100;
const HISTORY_MAX_PAGES = 20;

export interface AppleReconcileDeps {
  config: AppleConfigResult;
  clientsFactory: AppleClientsFactory;
  appleRepo: AppleBillingRepository;
  ops: BillingOpsRepository;
  notifications: AppleNotificationService;
  sync: AppleSync;
  clock: () => Date;
  holder: () => string;
  /** 경과 시간 측정(테스트 주입). 기본 Date.now. */
  nowMs?: () => number;
}

export interface AppleReconcileService {
  /** budgetMs: tick이 남겨 준 시간(3-2a). Apple 예산(120초)보다 작으면 그만큼만 쓴다. */
  run(options?: { budgetMs?: number }): Promise<AppleTickResult | null>;
}

function kstHour(date: Date): number {
  return new Date(date.getTime() + 9 * 60 * 60 * 1000).getUTCHours();
}

function dateOf(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function createAppleReconcileService(deps: AppleReconcileDeps): AppleReconcileService {
  const { clientsFactory, appleRepo, ops, notifications, sync, clock, holder } = deps;
  const nowMs = deps.nowMs ?? (() => Date.now());

  async function processPending(deadline: number): Promise<AppleTickResult["notifications"]> {
    const counts = { processed: 0, ignored: 0, failed: 0 };
    const pending = await appleRepo.listNotificationsToProcess(clock(), APPLE_NOTIFICATION_BATCH);
    for (const n of pending) {
      if (nowMs() > deadline) break;
      const outcome = await notifications.processById(n.id).catch((error: unknown) => {
        console.error("[apple-reconcile] 알림 재처리 예외", errorSummary(error));
        return "failed" as const;
      });
      if (outcome === "processed" || outcome === "ignored" || outcome === "failed") counts[outcome] += 1;
    }
    return counts;
  }

  async function dailyDue(now: Date): Promise<{ due: boolean; lastSucceededAt: Date | null }> {
    const lease = await appleRepo.getLease(APPLE_DAILY_LEASE);
    const lastSucceededAt = dateOf(lease?.lastResult?.["succeededAt"]);
    if (kstHour(now) < DAILY_START_HOUR_KST) return { due: false, lastSucceededAt };
    if (lastSucceededAt && now.getTime() - lastSucceededAt.getTime() < DAILY_INTERVAL_MS) return { due: false, lastSucceededAt };
    if (lease?.lastFinishedAt && now.getTime() - lease.lastFinishedAt.getTime() < DAILY_RETRY_SPACING_MS) return { due: false, lastSucceededAt };
    return { due: true, lastSucceededAt };
  }

  async function resync(config: AppleRuntimeConfig, target: AppleReconcileTarget): Promise<"same" | "drift" | "failed" | "skipped"> {
    if (!target.userId) return "skipped";
    if (!config.acceptedEnvironments.includes(target.environment)) return "skipped";
    try {
      const { result } = await sync.sync({
        config,
        userId: target.userId,
        environment: target.environment,
        originalTransactionId: target.originalTransactionId,
        transactionId: null,
        appAccountToken: null,
        boundVia: "reconcile",
      });
      return result.outcome === "applied" && result.previousStatus !== result.status ? "drift" : "same";
    } catch (error) {
      if (error instanceof AppleVerificationError && error.reason === "not_found") return "skipped";
      console.error("[apple-reconcile] 재조회 실패", errorSummary(error));
      return "failed";
    }
  }

  async function daily(config: AppleRuntimeConfig, deadline: number, lastSucceededAt: Date | null): Promise<NonNullable<AppleTickResult["daily"]>> {
    const now = clock();
    const result = { synced: 0, drift: 0, failed: 0, historyRecorded: 0 };
    const targets = [
      ...(await appleRepo.listSubscriptionsToReconcile(new Date(now.getTime() - RECENT_CLOSED_MS), APPLE_SUBSCRIPTION_BATCH)),
      ...(await appleRepo.listBindingsWithoutSubscription(APPLE_SUBSCRIPTION_BATCH)),
    ];
    const seen = new Set<string>();
    for (const target of targets) {
      if (seen.has(target.originalTransactionId) || seen.size >= APPLE_SUBSCRIPTION_BATCH) continue;
      seen.add(target.originalTransactionId);
      if (nowMs() > deadline) throw new Error("apple daily reconcile time budget exceeded");
      const outcome = await resync(config, target);
      if (outcome === "same" || outcome === "drift") result.synced += 1;
      if (outcome === "drift") result.drift += 1;
      if (outcome === "failed") result.failed += 1;
    }

    const start = new Date(
      Math.max(
        lastSucceededAt ? lastSucceededAt.getTime() - HISTORY_OVERLAP_MS : now.getTime() - FIRST_HISTORY_LOOKBACK_MS,
        now.getTime() - HISTORY_MAX_LOOKBACK_MS,
      ),
    );
    const { verifier, api } = clientsFactory(config);
    for (const environment of config.acceptedEnvironments) {
      let token: string | null = null;
      for (let page = 0; page < HISTORY_MAX_PAGES; page += 1) {
        if (nowMs() > deadline) throw new Error("apple daily reconcile time budget exceeded");
        const response = await api.getNotificationHistory(environment, { startDate: start, endDate: now }, token);
        for (const signed of response.signedPayloads) {
          try {
            const verified = await verifier.verifyNotification(signed);
            const { inserted } = await notifications.ingestVerified(verified, "history");
            if (inserted) result.historyRecorded += 1;
          } catch (error) {
            console.warn("[apple-reconcile] 이력 알림 검증·저장 실패 — 건너뜁니다", errorSummary(error));
          }
        }
        if (!response.hasMore || !response.paginationToken) break;
        token = response.paginationToken;
      }
    }
    if (result.drift > 0) billingAlert("apple_reconcile_drift", { detail: `drift ${result.drift}건(synced ${result.synced})` });
    return result;
  }

  return {
    async run(options = {}) {
      if (!deps.config.ok) return null;
      const config = deps.config.config;
      const deadline = nowMs() + Math.min(APPLE_STEP_BUDGET_MS, options.budgetMs ?? APPLE_STEP_BUDGET_MS);
      const notificationCounts = await processPending(deadline);

      const now = clock();
      const { due, lastSucceededAt } = await dailyDue(now);
      if (!due) return { notifications: notificationCounts, daily: null };
      const me = holder();
      if (!(await ops.tryAcquireLease(APPLE_DAILY_LEASE, me, DAILY_LEASE_TTL_SECONDS))) return { notifications: notificationCounts, daily: null };
      let dailyResult: NonNullable<AppleTickResult["daily"]> | null = null;
      let failure: string | null = null;
      try {
        dailyResult = await daily(config, deadline, lastSucceededAt);
      } catch (error) {
        failure = errorSummary(error);
        billingAlert("job_failed", { detail: `apple_daily: ${failure}` });
      } finally {
        try {
          await ops.releaseLease(APPLE_DAILY_LEASE, me, {
            ...(dailyResult ?? {}),
            // 성공했을 때만 성공 시각을 새로 쓴다. 실패면 이전 성공 시각을 유지해 30분 뒤 다시 시도한다.
            succeededAt: failure === null ? now.toISOString() : (lastSucceededAt?.toISOString() ?? null),
            error: failure,
          });
        } catch (error) {
          billingAlert("job_failed", { detail: `apple_daily lease 해제 실패(TTL ${DAILY_LEASE_TTL_SECONDS}초 뒤 자동 해제): ${errorSummary(error)}` });
        }
      }
      return { notifications: notificationCounts, daily: dailyResult };
    },
  };
}
