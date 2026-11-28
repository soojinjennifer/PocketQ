import express, { Router, type ErrorRequestHandler, type Request } from "express";
import type { z } from "zod";
import { authenticate } from "../../../middleware/authenticate";
import { createRateLimiter, rateLimiter } from "../../../middleware/rate-limiter";
import { bodyParserAppError, bodyParserError, logBodyParserError } from "../../../middleware/error-handler";
import { createFailureLimiter, createRequireAdminToken, createRequireAdminUser, type FailureLimitOptions } from "../../../middleware/require-ops-access";
import { validateRequest } from "../../../middleware/validate-request";
import { AppError } from "../../../shared/errors/AppError";
import type { BillingPhase2Deps } from "../billingDeps";
import { requestMeta } from "../billingContext";
import { asyncHandler, requireUser, routeParam } from "../routeHelpers";
import { appleEnvironmentSchema, appleNotificationSchema, applePurchaseStartSchema, appleTransactionSchema } from "./apple.schemas";

/**
 * 결제 3A Apple 인앱결제 API(계획 §4, L1 §8). requireEntitlement·requireBillingOpen은 붙이지 않는다 —
 * 체험이 끝난 사용자도 구매하고, 토스 결제를 긴급히 닫아도 Apple 거래 반영·알림 수신은 계속돼야 한다.
 * - 사용자: authenticate → rateLimiter → validate → handler. 서비스가 Apple env 설정(닫힘이면 403 `apple_iap_disabled`)을 확인한다.
 * - 알림(공개)은 `createAppleNotificationRouter`(전역 express.json보다 앞에 마운트).
 * - 관리자 테스트 알림: 3중 인증(X-Admin-Token → 관리자 JWT → 허용 목록), 실패만 세는 제한.
 */

/** Apple 테스트 알림 토큰 형식(예: "ce3af791-…-1674b43c1609_1667943410"). 라이브러리가 URL 경로에 그대로 붙이므로 `/`·`%`·`.` 등은 거부한다. */
export const APPLE_TEST_TOKEN_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/** 알림 엔드포인트 실패 제한 기본값: IP별 분당 실패(본문 오류·서명 검증 실패) 300회. 정상 알림은 세지도 막지도 않는다. */
export const NOTIFICATION_FAILURE_LIMIT: FailureLimitOptions = { maxFailures: 300, windowMs: 60_000 };

/**
 * App Store Server Notifications V2 수신(`POST /api/billing/apple/notifications`, 공개·Apple JWS 검증). 3A QA MEDIUM-1·2:
 * - **실패만 센다**(cron·관리자와 같은 방식): 잘못된 JSON·100KB 초과·스키마 오류·서명 검증 실패만 IP별로 세고, 한도를 넘으면 그 실패 응답을 429로 바꾼다.
 *   올바른 Apple 알림은 위조 요청이 아무리 많아도 막히지 않는다(TRUST_PROXY_HOPS 미설정으로 프록시 IP를 공유해도 기아 없음).
 * - 전역 `express.json()`보다 **앞에** 마운트하고 이 라우터 안에서 직접 파싱한다 — 파싱 오류도 실패로 세고 400/413으로 답하며 본문 원문을 로그에 남기지 않는다.
 * - 닫힘이면 503(Apple 재전송). 처리 흐름은 `appleNotificationService.receive`.
 */
export function createAppleNotificationRouter(deps: BillingPhase2Deps, limit: FailureLimitOptions = NOTIFICATION_FAILURE_LIMIT): Router {
  const router = Router();
  const failures = createFailureLimiter(limit);
  const PATH = "/api/billing/apple/notifications";

  function failureStatus(req: Request, error: AppError): AppError {
    return failures.recordFailure(req.ip ?? "unknown") ? new AppError("rate_limited", "요청이 너무 많습니다. 잠시 후 다시 시도해주세요.", 429) : error;
  }

  router.post(
    PATH,
    express.json({ limit: "100kb" }),
    asyncHandler(async (req, res) => {
      const parsed = appleNotificationSchema.safeParse(req.body);
      if (!parsed.success) throw failureStatus(req, new AppError("validation_error", "요청 형식이 올바르지 않습니다.", 400));
      try {
        await deps.apple.notifications.receive(parsed.data.signedPayload);
      } catch (error) {
        if (error instanceof AppError && error.code === "apple_transaction_invalid") throw failureStatus(req, error);
        throw error;
      }
      res.status(200).json({});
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
  router.use(PATH, parseErrors);
  return router;
}

export function createAppleRouter(deps: BillingPhase2Deps): Router {
  const router = Router();

  router.get(
    "/api/billing/apple/purchase-eligibility",
    authenticate,
    rateLimiter,
    asyncHandler(async (req, res) => {
      res.status(200).json(await deps.apple.eligibility.check(requireUser(req)));
    }),
  );

  router.post(
    "/api/billing/apple/purchase-start",
    authenticate,
    rateLimiter,
    validateRequest(applePurchaseStartSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof applePurchaseStartSchema>;
      res.status(200).json(await deps.apple.eligibility.purchaseStart(requireUser(req), body, requestMeta(req)));
    }),
  );

  router.post(
    "/api/billing/apple/transactions",
    authenticate,
    rateLimiter,
    validateRequest(appleTransactionSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof appleTransactionSchema>;
      res.status(200).json(await deps.apple.transactions.submit(requireUser(req), body));
    }),
  );

  const { adminToken, adminUserIds } = deps.access;
  const adminLimiter = createRateLimiter({ max: 20, windowMs: 60_000 });
  const adminChain = [createRequireAdminToken(adminToken, adminUserIds), authenticate, adminLimiter, createRequireAdminUser(adminUserIds)];

  router.post(
    "/admin/billing/apple/test-notification",
    ...adminChain,
    validateRequest(appleEnvironmentSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof appleEnvironmentSchema>;
      res.status(200).json(await deps.apple.admin.requestTestNotification(requireUser(req), body.environment));
    }),
  );

  router.get(
    "/admin/billing/apple/test-notification/:token",
    ...adminChain,
    asyncHandler(async (req, res) => {
      const parsed = appleEnvironmentSchema.safeParse(req.query);
      const token = routeParam(req, "token");
      if (!parsed.success || !APPLE_TEST_TOKEN_PATTERN.test(token)) throw new AppError("validation_error", "요청 형식이 올바르지 않습니다.", 400);
      res.status(200).json(await deps.apple.admin.testNotificationStatus(requireUser(req), parsed.data.environment, token));
    }),
  );

  return router;
}
