import { createHash } from "node:crypto";
import type { BillingOpsRepository } from "../../../infrastructure/persistence/billingOpsRepository";
import type { CreditOrderRepository } from "../../../infrastructure/persistence/creditOrderRepository";
import { TossApiError } from "../../../infrastructure/payments/toss/tossClient";
import type { TossPaymentClientFactory } from "../../../infrastructure/payments/toss/tossPaymentClient";
import { AppError } from "../../../shared/errors/AppError";
import { billingAlert } from "../opsAlert";
import { parseWebhookCreatedAt, TOSS_WEBHOOK_PROCESS_TIMEOUT_MS, type TossWebhookHeaders, type TossWebhookReceiveOutcome } from "../tossWebhookService";
import { verifyTossWebhookSignature, type WebhookKeyVariant } from "../tossWebhookSignature";
import type { CreditPaymentConfigResult } from "./creditPaymentConfig";
import { isPaidLike, isTossCaptured, type CreditSettlement } from "./creditSettlement";

/**
 * 충전 결제 웹훅(`POST /api/billing/credits/webhook`, C2, docs/API_SPEC.md "충전 결제 웹훅").
 * 일반결제 MID 전용 경로·시크릿(`TOSS_PAYMENT_WEBHOOK_SECRET`). 같은 MID면 기존 웹훅에서 분기하는 안은 결정 필요(L1 Q39).
 *
 * - 서명·5분 규칙·원문 바이트 검증은 기존 웹훅과 같다(`verifyTossWebhookSignature`). 시크릿이 없으면 503.
 * - 먼저 저장(`toss_webhook_events`, dedupe = `creditWebhookDedupeKey` 해시 — 본문에 eventId가 없다)하고 5초 안에 처리,
 *   못 끝내면 200(pending)으로 답한다(토스 10초 규칙). 실패는 재처리 큐 대신 tick의 주문 정리·일일 대조가 맞춘다.
 * - 본문 값을 믿지 않는다: `GET /v1/payments/{paymentKey}`로 다시 조회한 결과로만 confirm·tick과 같은 경로(`settlement`)를 탄다.
 *   지급·회수는 1회(RPC 멱등). 우리 요청이 아닌 취소(상점관리자 직접 취소)는 알림만(`credit_external_cancel`).
 */

export const CREDIT_WEBHOOK_EVENTS: ReadonlySet<string> = new Set(["PAYMENT_STATUS_CHANGED", "CANCEL_STATUS_CHANGED"]);

export interface CreditWebhookSettings {
  secret: string;
  keyFormat?: WebhookKeyVariant | undefined;
}

export interface CreditWebhookService {
  readonly enabled: boolean;
  receive(rawBody: Buffer, headers: TossWebhookHeaders): Promise<TossWebhookReceiveOutcome>;
}

export interface CreditWebhookDeps {
  ops: Pick<BillingOpsRepository, "recordTossWebhook" | "finishTossWebhook">;
  orders: Pick<CreditOrderRepository, "getOrder" | "getOrderByPaymentKey">;
  settlement: CreditSettlement;
  paymentConfig: CreditPaymentConfigResult;
  paymentFactory: TossPaymentClientFactory;
  settings: CreditWebhookSettings;
  clock: () => Date;
  nowMs?: () => number;
  processTimeoutMs?: number;
}

/**
 * 중복 판정 키(`toss_webhook_events.dedupe_key`, 200자 제한): `cr:` + sha256(paymentKey:eventType:status:취소 건수:마지막 취소 transactionKey).
 * 취소 건수·마지막 취소 키를 넣어 두 번째 PARTIAL_CANCELED(상태 문자열은 같음)가 중복으로 버려지지 않게 한다.
 */
export function creditWebhookDedupeKey(paymentKey: string | null, eventType: string | null, status: string | null, cancels: unknown): string {
  const list = Array.isArray(cancels) ? (cancels as unknown[]) : [];
  const last = list.length > 0 ? record(list[list.length - 1]) : null;
  const lastKey = last && typeof last["transactionKey"] === "string" ? last["transactionKey"] : "";
  const material = [paymentKey ?? "none", eventType ?? "none", status ?? "none", String(list.length), lastKey].join(":");
  return `cr:${createHash("sha256").update(material, "utf8").digest("hex")}`;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function str(value: unknown, max = 200): string | null {
  return typeof value === "string" && value !== "" ? value.slice(0, max) : null;
}

export function createCreditWebhookService(deps: CreditWebhookDeps): CreditWebhookService {
  const { ops, orders, settlement, paymentConfig, paymentFactory, settings, clock } = deps;
  const nowMs = deps.nowMs ?? (() => Date.now());
  const processTimeoutMs = deps.processTimeoutMs ?? TOSS_WEBHOOK_PROCESS_TIMEOUT_MS;

  async function finish(id: string, status: "processed" | "ignored" | "failed", outcome: string, error: string | null): Promise<void> {
    await ops.finishTossWebhook({ id, status, outcome, error, nextAttemptAt: null });
  }

  async function processEvent(id: string, paymentKey: string): Promise<"processed" | "ignored" | "failed"> {
    try {
      if (!paymentConfig.ok) {
        await finish(id, "failed", "payment_config_missing", paymentConfig.reason);
        billingAlert("webhook_processing_failed", { code: "credit_payment_config", detail: "충전 웹훅을 받았지만 일반결제 키가 없음" });
        return "failed";
      }
      const toss = paymentFactory(paymentConfig.config.secretKey);
      let payment;
      try {
        payment = await toss.getPayment(paymentKey);
      } catch (error) {
        if (error instanceof TossApiError && error.status === 404) {
          await finish(id, "ignored", "payment_not_found", null);
          return "ignored";
        }
        throw error;
      }
      const order = (payment.orderId ? await orders.getOrder(payment.orderId) : null) ?? (await orders.getOrderByPaymentKey(paymentKey));
      if (!order) {
        billingAlert("toss_unknown_order", { orderId: payment.orderId, detail: "충전 웹훅의 결제가 credit_orders에 없음" });
        await finish(id, "ignored", "order_not_found", null);
        return "ignored";
      }
      if (!isPaidLike(order)) {
        // 남은 금액 자동 취소는 기록만 한다(웹훅 5초 예산) — 토스 전송은 tick 재전송이 한다.
        const result = await settlement.applyPayment(order, payment, null);
        await finish(id, "processed", `settle_${result.type}`, null);
        return "processed";
      }
      if (isTossCaptured(payment)) await settlement.syncCancels(order, payment);
      await finish(id, "processed", "synced", null);
      return "processed";
    } catch (error) {
      const code = error instanceof TossApiError ? error.code : error instanceof Error ? error.name : "unknown";
      console.error(`[credit-webhook] 처리 실패 — tick 주문 정리·일일 대조가 다시 맞춥니다`, code);
      billingAlert("webhook_processing_failed", { code, detail: "충전 웹훅 처리 실패" });
      try {
        await finish(id, "failed", "error", code);
      } catch {
        // received로 남는다.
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
        billingAlert("webhook_signature_invalid", { code: verified.reason, detail: "credit_webhook" });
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
      const data = record(body["data"]);
      const paymentKey = data ? str(data["paymentKey"], 200) : null;
      const orderId = data ? str(data["orderId"], 64) : null;
      const status = data ? str(data["status"], 40) : null;
      const relevant = eventType !== null && CREDIT_WEBHOOK_EVENTS.has(eventType) && paymentKey !== null && (orderId === null || orderId.startsWith("cr_"));
      const dedupeKey = creditWebhookDedupeKey(paymentKey, eventType, status, data ? data["cancels"] : undefined);
      const retried = headers.retriedCount && /^\d{1,6}$/.test(headers.retriedCount) ? Number(headers.retriedCount) : null;
      const stored = await ops.recordTossWebhook({
        dedupeKey,
        eventId: null,
        eventType,
        eventCreatedAt: parseWebhookCreatedAt(body["createdAt"]),
        fingerprint: null,
        payload: { eventType, createdAt: str(body["createdAt"], 40), orderId, status, source: "credit", signatureVariant: verified.variant },
        retriedCount: retried,
      });
      console.info(`[credit-webhook] ${JSON.stringify({ type: eventType, orderId, status, inserted: stored.inserted, stored: stored.status, retried, at: clock().toISOString() })}`);
      if (!stored.inserted && (stored.status === "processed" || stored.status === "ignored")) return "duplicate";
      if (!relevant || paymentKey === null) {
        await finish(stored.id, "ignored", "unsupported_event", null);
        return "ignored";
      }
      return withTimeout(processEvent(stored.id, paymentKey), "pending" as const);
    },
  };
}
