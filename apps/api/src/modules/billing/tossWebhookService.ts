import { createHash } from "node:crypto";
import { TOSS_WEBHOOK_MAX_ATTEMPTS, type BillingOpsRepository } from "../../infrastructure/persistence/billingOpsRepository";
import { AppError } from "../../shared/errors/AppError";
import { createBillingKeyFingerprinter, type BillingKeyFingerprinter } from "./billingKeyFingerprint";
import type { CheckoutConfigResult } from "./checkoutAvailability";
import { maskForLog } from "./maskers";
import { billingAlert } from "./opsAlert";
import { billingKeyAad, createSecretBox } from "./secretBox";
import { verifyTossWebhookSignature, type WebhookKeyVariant } from "./tossWebhookSignature";

/**
 * 토스 웹훅 수신·처리(결제 3-2 §2). 빌링 관련 웹훅은 사실상 `BILLING_DELETED`뿐이다(자동결제 승인·취소에는 웹훅이 오지 않는다 — 토스 문서 WHE).
 * 1. 서명 검증(`tossWebhookSignature`) — 실패는 401(라우터가 실패로 센다). 원문·billingKey는 로그에 남기지 않는다.
 * 2. 저장(`billing_record_toss_webhook`, dedupe_key = `evt:{eventId}` 또는 `body:{sha256(원문)}`). payload는 허용 목록 필드만, billingKey는 지문으로만.
 * 3. 처리(5초 안, 넘으면 received로 두고 tick이 다시 한다): BILLING_DELETED → 지문으로 카드를 deleted로(구독 상태는 그대로 — 다음 claim이 no_card →
 *    past_due). 사용 중인 카드였으면 `billing_key_deleted`(warn). 일치 행이 없는데 지문 빈 카드가 남았으면 failed(pending_backfill) → 백필 뒤 재처리.
 *    그 밖의 이벤트는 ignored로 저장만 하고 토스를 부르지 않는다.
 * 저장에 성공하면 처리 결과와 무관하게 200(토스 재전송 불필요). 저장 실패는 500(토스가 재전송한다).
 */

export const TOSS_WEBHOOK_PROCESS_TIMEOUT_MS = 5_000;
export const TOSS_WEBHOOK_RETRY_DELAY_MS = 10 * 60 * 1000;
/** 저장 직후 처리 중일 수 있는 received는 이만큼 지난 뒤에만 tick이 다시 처리한다. */
export const TOSS_WEBHOOK_RECEIVED_GRACE_MS = 60 * 1000;
export const TOSS_WEBHOOK_RETRY_BATCH = 50;
export const FINGERPRINT_BACKFILL_BATCH = 100;
export const BILLING_DELETED = "BILLING_DELETED";

export interface TossWebhookSettings {
  /** TOSS_WEBHOOK_SECRET. 비면 웹훅 닫힘(503). */
  secret: string;
  keyFormat?: WebhookKeyVariant | undefined;
}

export interface TossWebhookHeaders {
  signature: string | undefined;
  transmissionTime: string | undefined;
  retriedCount: string | undefined;
}

export type TossWebhookReceiveOutcome = "processed" | "ignored" | "failed" | "duplicate" | "pending";

export interface TossWebhookMaintenanceResult {
  backfilled: number;
  backfillFailed: number;
  retried: number;
}

export interface TossWebhookService {
  readonly enabled: boolean;
  /** 원문(Buffer)과 헤더로 검증·저장·처리. 서명 실패 401·본문 오류 400(AppError), 저장 실패는 그대로 던진다(500). */
  receive(rawBody: Buffer, headers: TossWebhookHeaders): Promise<TossWebhookReceiveOutcome>;
  /** tick 대사 단계: 지문 백필(100건) → 백필 대기·미완료 웹훅 재처리(50건). */
  maintain(): Promise<TossWebhookMaintenanceResult>;
}

export interface TossWebhookServiceDeps {
  ops: BillingOpsRepository;
  config: CheckoutConfigResult;
  settings: TossWebhookSettings;
  clock: () => Date;
  /** 서명 시각 비교용(기본 Date.now — 서버 실제 시각). */
  nowMs?: () => number;
  processTimeoutMs?: number;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function str(value: unknown, max = 200): string | null {
  return typeof value === "string" && value !== "" ? value.slice(0, max) : null;
}

/** createdAt: 오프셋이 없으면 KST로 해석한다(토스 문서 WHE). */
export function parseWebhookCreatedAt(value: unknown): Date | null {
  if (typeof value !== "string" || value === "") return null;
  const hasOffset = /(Z|[+-]\d{2}:?\d{2})$/.test(value);
  const ms = Date.parse(hasOffset ? value : `${value}+09:00`);
  return Number.isNaN(ms) ? null : new Date(ms);
}

function errorText(error: unknown): string {
  const code: unknown = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
  if (typeof code === "string") return code;
  return error instanceof Error ? error.name : "unknown";
}

export function createTossWebhookService(deps: TossWebhookServiceDeps): TossWebhookService {
  const { ops, config, settings, clock } = deps;
  const nowMs = deps.nowMs ?? (() => Date.now());
  const processTimeoutMs = deps.processTimeoutMs ?? TOSS_WEBHOOK_PROCESS_TIMEOUT_MS;
  const fingerprinter: BillingKeyFingerprinter | null = config.ok ? createBillingKeyFingerprinter(config.config.encryptionKey) : null;

  async function finish(id: string, status: "processed" | "ignored" | "failed", outcome: string, error: string | null, retry: boolean): Promise<void> {
    await ops.finishTossWebhook({ id, status, outcome, error, nextAttemptAt: retry ? new Date(clock().getTime() + TOSS_WEBHOOK_RETRY_DELAY_MS) : null });
  }

  /** 저장된 이벤트 1건 처리. 예외는 failed(10분 뒤 재처리)로 남긴다. */
  async function processEvent(id: string, eventType: string | null, fingerprint: string | null, hasBillingKey: boolean): Promise<"processed" | "ignored" | "failed"> {
    try {
      if (eventType !== BILLING_DELETED) {
        await finish(id, "ignored", "unsupported_event", null, false);
        return "ignored";
      }
      if (!fingerprint) {
        if (!hasBillingKey) {
          await finish(id, "ignored", "no_billing_key", null, false);
          return "ignored";
        }
        // 결제 env 설정(암호화 키)이 없으면 지문을 만들 수 없다 — 카드도 없을 것이다. 운영 확인용으로 failed(재처리 없음).
        await finish(id, "failed", "fingerprint_unavailable", "fingerprint_unavailable", false);
        billingAlert("webhook_processing_failed", { code: "fingerprint_unavailable", detail: "BILLING_DELETED 지문 계산 불가(결제 env 설정 확인)" });
        return "failed";
      }
      const marked = await ops.markMethodDeleted(fingerprint, clock());
      switch (marked.outcome) {
        case "deleted":
          if (marked.inUse) {
            billingAlert("billing_key_deleted", {
              subscriptionId: marked.subscriptionId,
              userId: marked.userId,
              code: marked.subscriptionStatus,
              detail: "사용 중인 카드의 빌링키가 토스에서 삭제됨 — 다음 결제는 no_card(past_due)",
            });
          }
          await finish(id, "processed", marked.inUse ? "deleted_in_use" : "deleted", null, false);
          return "processed";
        case "already":
          await finish(id, "processed", "already", null, false);
          return "processed";
        case "not_found":
          await finish(id, "ignored", "not_found", null, false);
          return "ignored";
        case "pending_backfill":
          await finish(id, "failed", "pending_backfill", "pending_backfill", true);
          return "failed";
      }
    } catch (error) {
      console.error(`[toss-webhook] 처리 실패 — 10분 뒤 다시 처리합니다(event ${maskForLog(id)})`, errorText(error));
      billingAlert("webhook_processing_failed", { code: errorText(error) });
      try {
        await finish(id, "failed", "error", errorText(error), true);
      } catch (finishError) {
        console.error("[toss-webhook] 실패 기록도 실패 — received로 남아 tick이 다시 처리합니다", errorText(finishError));
      }
      return "failed";
    }
  }

  async function withTimeout<T>(work: Promise<T>, fallback: T): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(fallback), processTimeoutMs);
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  return {
    enabled: settings.secret !== "",

    async receive(rawBody, headers) {
      if (settings.secret === "") throw new AppError("webhook_unavailable", "사용할 수 없습니다.", 503);
      const verified = verifyTossWebhookSignature({
        rawBody,
        signatureHeader: headers.signature,
        transmissionTime: headers.transmissionTime,
        secret: settings.secret,
        keyFormat: settings.keyFormat,
        nowMs: nowMs(),
      });
      if (!verified.ok) {
        billingAlert("webhook_signature_invalid", { code: verified.reason });
        throw new AppError("webhook_signature_invalid", "서명이 올바르지 않습니다.", 401);
      }
      let body: Record<string, unknown> | null;
      try {
        body = record(JSON.parse(rawBody.toString("utf8")) as unknown);
      } catch {
        body = null;
      }
      if (!body) throw new AppError("validation_error", "요청 형식이 올바르지 않습니다.", 400);

      const eventType = str(body["eventType"], 64);
      const eventId = str(body["eventId"], 120);
      const data = record(body["data"]);
      const billingKey = data && typeof data["billingKey"] === "string" && data["billingKey"] !== "" ? data["billingKey"] : null;
      const fingerprint = eventType === BILLING_DELETED && billingKey && fingerprinter ? fingerprinter(billingKey) : null;
      const dedupeKey = eventId ? `evt:${eventId}` : `body:${createHash("sha256").update(rawBody).digest("hex")}`;
      const retried = headers.retriedCount && /^\d{1,6}$/.test(headers.retriedCount) ? Number(headers.retriedCount) : null;
      const payload: Record<string, unknown> = {
        eventType,
        createdAt: str(body["createdAt"], 40),
        ...(eventId ? { eventId } : {}),
        ...(str(body["version"], 20) ? { version: str(body["version"], 20) } : {}),
        hasBillingKey: billingKey !== null,
        ...(data && str(data["reason"]) ? { reason: str(data["reason"]) } : {}),
        signatureVariant: verified.variant,
      };
      const stored = await ops.recordTossWebhook({
        dedupeKey,
        eventId,
        eventType,
        eventCreatedAt: parseWebhookCreatedAt(body["createdAt"]),
        fingerprint,
        payload,
        retriedCount: retried,
      });
      console.info(`[toss-webhook] ${JSON.stringify({ type: eventType, variant: verified.variant, inserted: stored.inserted, status: stored.status, retried })}`);
      if (!stored.inserted && (stored.status === "processed" || stored.status === "ignored")) return "duplicate";
      return withTimeout(processEvent(stored.id, eventType, fingerprint, billingKey !== null), "pending" as const);
    },

    async maintain() {
      const result: TossWebhookMaintenanceResult = { backfilled: 0, backfillFailed: 0, retried: 0 };
      if (config.ok && fingerprinter) {
        const box = createSecretBox(config.config.encryptionKey);
        const missing = await ops.listMethodsWithoutFingerprint(FINGERPRINT_BACKFILL_BATCH);
        for (const method of missing) {
          try {
            if (!method.userId) {
              result.backfillFailed += 1;
              continue;
            }
            const outcome = await ops.setMethodFingerprint(method.id, fingerprinter(box.open(method.billingKeyEncrypted, billingKeyAad(method.userId))));
            if (outcome === "set") result.backfilled += 1;
            if (outcome === "conflict") {
              result.backfillFailed += 1;
              billingAlert("fingerprint_conflict", { userId: method.userId, detail: "같은 빌링키 지문이 다른 카드 행에 있음 — 운영 확인" });
            }
          } catch (error) {
            result.backfillFailed += 1;
            console.error(`[toss-webhook] 지문 백필 실패(method ${maskForLog(method.id)})`, errorText(error));
          }
        }
      }
      const now = clock();
      const pending = await ops.listTossWebhooksToRetry(now, new Date(now.getTime() - TOSS_WEBHOOK_RECEIVED_GRACE_MS), TOSS_WEBHOOK_RETRY_BATCH);
      for (const event of pending) {
        const outcome = await processEvent(event.id, event.eventType, event.fingerprint, true);
        result.retried += 1;
        // 이번 시도가 마지막(시도 상한 도달)인데도 실패면 더는 자동 재처리하지 않는다 — 운영 확인(3-2 QA LOW).
        if (outcome === "failed" && event.attempts + 1 >= TOSS_WEBHOOK_MAX_ATTEMPTS) {
          billingAlert("webhook_retry_exhausted", { code: String(TOSS_WEBHOOK_MAX_ATTEMPTS), detail: `웹훅 재처리 ${TOSS_WEBHOOK_MAX_ATTEMPTS}회 소진(event ${maskForLog(event.id)}) — 자동 재처리 중지` });
        }
      }
      if (result.backfilled + result.backfillFailed + result.retried > 0) console.info(`[toss-webhook] 유지 작업 ${JSON.stringify(result)}`);
      return result;
    },
  };
}
