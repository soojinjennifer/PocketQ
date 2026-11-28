import type { AppleBillingRepository, AppleNotificationSource, StoredNotification } from "../../../infrastructure/persistence/appleBillingRepository";
import type { BillingCheckoutRepository } from "../../../infrastructure/persistence/billingCheckoutRepository";
import type { GuardianConsentRepository } from "../../../infrastructure/persistence/guardianConsentRepository";
import type { AppleConfigResult, AppleRuntimeConfig } from "../../../infrastructure/payments/apple/appleConfig";
import { AppleApiError, AppleVerificationError, type VerifiedNotification } from "../../../infrastructure/payments/apple/applePorts";
import type { AppleClientsFactory } from "../../../infrastructure/payments/apple/resolveAppleClients";
import { AppError } from "../../../shared/errors/AppError";
import { billingAlert } from "../opsAlert";
import { errorSummary } from "./appleErrors";
import { expectedFromNotification, RECORD_ONLY_NOTIFICATION_TYPES, SYNC_NOTIFICATION_TYPES } from "./appleSnapshot";
import type { AppleSync } from "./appleSync";

/**
 * App Store Server Notifications V2 수신·재처리(계획 §4.4·§5.2, L1 §6A.4).
 * 수신: 설정 닫힘 503(Apple 재전송) → 서명 검증(실패 400, **저장하지 않음**, 상태 불변) → notificationUUID 멱등 저장 →
 * claim(CAS 잠금, TTL) → 처리(재조회 sync) → finish. 처리 실패·시간 초과여도 저장이 끝났으므로 200 — 재처리는 tick이 한다.
 * 잠금은 finish가 풀고, finish 자체가 실패해도 TTL이 지나면 다음 tick이 다시 잡는다(영구 잠금 없음).
 * 재시도 backoff: 10분 × 2^(시도−1), 상한 24시간, 최대 8회(넘으면 failed 고정 + 알림 — 일 1회 대사가 결국 상태를 맞춘다).
 * Apple API 429는 시도 횟수를 늘리지 않고 다음 tick으로 미룬다.
 */

export const NOTIFICATION_LOCK_TTL_SECONDS = 120;
export const NOTIFICATION_MAX_ATTEMPTS = 8;
export const WEBHOOK_PROCESS_BUDGET_MS = 5_000;
const BACKOFF_BASE_MS = 10 * 60 * 1000;
const BACKOFF_MAX_MS = 24 * 60 * 60 * 1000;

export type ProcessOutcome = "processed" | "ignored" | "failed" | "skipped";

export interface AppleNotificationDeps {
  config: AppleConfigResult;
  clientsFactory: AppleClientsFactory;
  appleRepo: AppleBillingRepository;
  repo: BillingCheckoutRepository;
  guardianRepo: GuardianConsentRepository;
  sync: AppleSync;
  clock: () => Date;
  /** 웹훅 응답 전 처리 대기 한도(테스트 주입). */
  processBudgetMs?: number;
}

export interface AppleNotificationService {
  /** 웹훅. 검증 실패는 AppError(400), 닫힘은 503. 저장 뒤에는 처리 결과와 무관하게 정상 반환. */
  receive(signedPayload: string): Promise<void>;
  /** 이미 검증된 알림을 저장하고(이력·테스트) 처리한다. */
  ingestVerified(notification: VerifiedNotification, source: AppleNotificationSource): Promise<{ inserted: boolean; outcome: ProcessOutcome }>;
  /** 저장된 알림 1건을 잠그고 처리한다(tick 재처리). */
  processById(id: string): Promise<ProcessOutcome>;
}

export function backoffMs(attempts: number): number {
  return Math.min(BACKOFF_BASE_MS * 2 ** Math.max(attempts - 1, 0), BACKOFF_MAX_MS);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

export function createAppleNotificationService(deps: AppleNotificationDeps): AppleNotificationService {
  const { clientsFactory, appleRepo, repo, guardianRepo, sync, clock } = deps;
  const budget = deps.processBudgetMs ?? WEBHOOK_PROCESS_BUDGET_MS;

  async function isMinor(userId: string): Promise<boolean> {
    return (await repo.getProfile(userId))?.ageDeclaration === "minor_under_19";
  }

  async function handle(config: AppleRuntimeConfig, n: StoredNotification): Promise<{ status: "processed" | "ignored"; outcome: string }> {
    const type = n.notificationType ?? "";
    if (type === "TEST") {
      console.info("[apple-notify] TEST 알림 수신(연결 확인)");
      return { status: "ignored", outcome: "test" };
    }
    if (!SYNC_NOTIFICATION_TYPES.has(type) && !RECORD_ONLY_NOTIFICATION_TYPES.has(type)) return { status: "ignored", outcome: "unsupported_type" };
    const otid = n.originalTransactionId;
    if (!otid || !n.environment) return { status: "ignored", outcome: "no_original_transaction" };
    if (!config.acceptedEnvironments.includes(n.environment)) return { status: "ignored", outcome: "environment_not_accepted" };

    const txInfo = asRecord(asRecord(n.payload["data"])?.["transactionInfo"]);
    const appAccountToken = str(txInfo?.["appAccountToken"]);
    const transactionId = str(txInfo?.["transactionId"]);
    const binding = await appleRepo.getBinding(otid);
    let userId: string | null;
    if (binding) {
      userId = binding.userId;
    } else {
      userId = appAccountToken ? await appleRepo.findUserByCustomerKey(appAccountToken) : null;
    }
    if (!userId) {
      billingAlert("apple_unbound_notification", { otid, code: type });
      return { status: "ignored", outcome: "unbound" };
    }

    if (RECORD_ONLY_NOTIFICATION_TYPES.has(type)) {
      if (type === "PRICE_INCREASE" && (await isMinor(userId))) billingAlert("apple_price_increase", { userId, otid, code: n.subtype });
      return { status: "processed", outcome: "recorded" };
    }

    let result;
    try {
      ({ result } = await sync.sync({ config, userId, environment: n.environment, originalTransactionId: otid, transactionId, appAccountToken, boundVia: "notification" }));
    } catch (error) {
      if (error instanceof AppleVerificationError && (error.reason === "product" || error.reason === "type")) return { status: "ignored", outcome: "unknown_product" };
      throw error;
    }
    const expected = expectedFromNotification(type, n.subtype);
    if (result.outcome === "applied" && expected && result.status && !expected.includes(result.status)) {
      billingAlert("apple_state_mismatch", { userId, otid, code: `${type}${n.subtype ? `/${n.subtype}` : ""}`, detail: `재조회 결과 ${result.status}` });
    }
    if (type === "DID_RENEW" && (await isMinor(userId))) {
      const latest = await guardianRepo.getLatest(userId);
      if (latest?.status === "revoked") billingAlert("apple_renewed_after_guardian_revoke", { userId, otid, subscriptionId: result.subscriptionId });
    }
    return { status: "processed", outcome: `${result.outcome}${result.status ? `:${result.status}` : ""}` };
  }

  async function processById(id: string): Promise<ProcessOutcome> {
    if (!deps.config.ok) return "skipped";
    const config = deps.config.config;
    const now = clock();
    const claimed = await appleRepo.claimNotification(id, now, NOTIFICATION_LOCK_TTL_SECONDS, NOTIFICATION_MAX_ATTEMPTS);
    if (!claimed) return "skipped";
    const n = await appleRepo.getNotification(id).catch(() => null);
    try {
      if (!n) throw new Error("notification row missing");
      const done = await handle(config, n);
      await appleRepo.finishNotification({ id, status: done.status, outcome: done.outcome, error: null, nextAttemptAt: null, releaseAttempt: false });
      return done.status;
    } catch (error) {
      const attempts = n?.attempts ?? 1;
      const rateLimited = error instanceof AppleApiError && error.status === 429;
      const exhausted = !rateLimited && attempts >= NOTIFICATION_MAX_ATTEMPTS;
      const failedAt = clock();
      const nextAttemptAt = exhausted ? null : rateLimited ? failedAt : new Date(failedAt.getTime() + backoffMs(attempts));
      if (exhausted) billingAlert("apple_notification_failed", { otid: n?.originalTransactionId ?? null, code: n?.notificationType ?? null, detail: errorSummary(error) });
      try {
        await appleRepo.finishNotification({ id, status: "failed", outcome: null, error: errorSummary(error), nextAttemptAt, releaseAttempt: rateLimited });
      } catch (finishError) {
        // 잠금 TTL(120초)이 지나면 다음 tick이 다시 잡는다.
        console.error("[apple-notify] 처리 실패 기록에 실패 — 잠금 TTL 뒤 재처리됩니다", errorSummary(finishError));
      }
      return "failed";
    }
  }

  async function record(notification: VerifiedNotification, source: AppleNotificationSource) {
    return appleRepo.recordNotification({
      notificationUUID: notification.notificationUUID,
      notificationType: notification.notificationType,
      subtype: notification.subtype,
      originalTransactionId: notification.transaction?.originalTransactionId ?? notification.renewalInfo?.originalTransactionId ?? null,
      environment: notification.environment,
      signedDate: notification.signedDate,
      payload: notification.payload,
      source,
    });
  }

  async function ingestVerified(notification: VerifiedNotification, source: AppleNotificationSource): Promise<{ inserted: boolean; outcome: ProcessOutcome }> {
    const recorded = await record(notification, source);
    if (!recorded.inserted && (recorded.status === "processed" || recorded.status === "ignored")) return { inserted: false, outcome: "skipped" };
    return { inserted: recorded.inserted, outcome: await processById(recorded.id) };
  }

  return {
    async receive(signedPayload) {
      if (!deps.config.ok) throw new AppError("internal_unavailable", "사용할 수 없습니다.", 503);
      const { verifier } = clientsFactory(deps.config.config);
      let notification: VerifiedNotification;
      try {
        notification = await verifier.verifyNotification(signedPayload);
      } catch (error) {
        if (error instanceof AppleVerificationError) {
          console.warn(`[apple-notify] 알림 검증 실패 — 저장하지 않습니다(이유: ${error.reason})`);
          if (error.retryable) throw new AppError("internal_unavailable", "잠시 후 다시 시도해 주세요.", 503);
          throw new AppError("apple_transaction_invalid", "알림을 확인할 수 없어요.", 400, { reason: error.reason });
        }
        throw error;
      }
      // 저장은 응답 전에 끝나야 한다 — 저장이 실패하면 503으로 Apple 재전송을 받는다.
      let recorded: Awaited<ReturnType<typeof record>>;
      try {
        recorded = await record(notification, "webhook");
      } catch (error) {
        console.error("[apple-notify] 알림 저장 실패 — Apple 재전송을 기다립니다", errorSummary(error));
        throw new AppError("internal_unavailable", "잠시 후 다시 시도해 주세요.", 503);
      }
      if (!recorded.inserted && (recorded.status === "processed" || recorded.status === "ignored")) return;
      const work = processById(recorded.id).catch((error: unknown) => {
        // claim·조회 단계 예외. 잠금 TTL 뒤 tick이 다시 처리한다.
        console.error("[apple-notify] 알림 처리 중 예외 — tick이 재처리합니다", errorSummary(error));
        return "failed" as const;
      });
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, budget);
      });
      // 처리 시간 한도(5초)를 넘기면 먼저 200을 준다. 처리는 계속되고 finish가 잠금을 푼다.
      await Promise.race([work, timeout]);
      if (timer) clearTimeout(timer);
    },
    ingestVerified,
    processById,
  };
}
