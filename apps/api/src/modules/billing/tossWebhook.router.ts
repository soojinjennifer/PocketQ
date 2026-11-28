import express, { Router, type ErrorRequestHandler, type Request } from "express";
import { bodyParserAppError, bodyParserError, logBodyParserError } from "../../middleware/error-handler";
import { createFailureLimiter, type FailureLimitOptions } from "../../middleware/require-ops-access";
import { AppError } from "../../shared/errors/AppError";
import type { BillingPhase2Deps } from "./billingDeps";
import { asyncHandler } from "./routeHelpers";

/**
 * 토스 웹훅 수신(`POST /api/billing/webhook`, 공개·서명 검증, 결제 3-2 §2).
 * - 전역 `express.json()`보다 **앞에** 마운트한다: 서명은 원문 바이트로 검증해야 하므로 `express.raw`(64KB)로 받는다.
 *   전역 json이 먼저 돌면 원문을 잃는다(테스트가 위치 변이를 잡는다).
 * - `TOSS_WEBHOOK_SECRET`이 비면 503(기본 닫힘, 토스가 재전송한다). 이 응답은 실패로 세지 않는다.
 * - **실패만 센다**(Apple 알림·cron과 같은 방식): 서명 없음·불일치·시각 초과(401), 본문 오류(400)·64KB 초과(413)만 IP별로 세고,
 *   한도(분당 100회)를 넘으면 그 실패 응답을 429로 바꾼다. 올바른 서명의 웹훅은 세지도 막지도 않는다.
 * - 원문·billingKey는 로그에 남기지 않는다(본문 파싱 오류도 유형·상태만).
 */
export const TOSS_WEBHOOK_PATH = "/api/billing/webhook";
export const TOSS_WEBHOOK_FAILURE_LIMIT: FailureLimitOptions = { maxFailures: 100, windowMs: 60_000 };
export const TOSS_WEBHOOK_BODY_LIMIT = "64kb";

export function createTossWebhookRouter(deps: BillingPhase2Deps, limit: FailureLimitOptions = TOSS_WEBHOOK_FAILURE_LIMIT): Router {
  const router = Router();
  const failures = createFailureLimiter(limit);

  function failureStatus(req: Request, error: AppError): AppError {
    return failures.recordFailure(req.ip ?? "unknown") ? new AppError("rate_limited", "요청이 너무 많습니다. 잠시 후 다시 시도해주세요.", 429) : error;
  }

  router.post(
    TOSS_WEBHOOK_PATH,
    express.raw({ type: () => true, limit: TOSS_WEBHOOK_BODY_LIMIT }),
    asyncHandler(async (req, res) => {
      if (!deps.tossWebhook.enabled) throw new AppError("webhook_unavailable", "사용할 수 없습니다.", 503);
      const raw: unknown = req.body;
      const rawBody = Buffer.isBuffer(raw) ? raw : Buffer.alloc(0);
      try {
        await deps.tossWebhook.receive(rawBody, {
          signature: req.header("tosspayments-webhook-signature"),
          transmissionTime: req.header("tosspayments-webhook-transmission-time"),
          retriedCount: req.header("tosspayments-webhook-transmission-retried-count"),
        });
      } catch (error) {
        if (error instanceof AppError && (error.status === 400 || error.status === 401)) throw failureStatus(req, error);
        throw error;
      }
      res.status(200).json({ ok: true });
    }),
  );

  const parseErrors: ErrorRequestHandler = (err, req, _res, next) => {
    const info = bodyParserError(err);
    if (!info) {
      next(err);
      return;
    }
    logBodyParserError(info, req);
    next(failureStatus(req, bodyParserAppError(info)));
  };
  router.use(TOSS_WEBHOOK_PATH, parseErrors);
  return router;
}
