import express, { Router, type ErrorRequestHandler, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import type { CreditCheckoutPreviewResponse } from "shared-types";
import type { z } from "zod";
import { authenticate } from "../../../middleware/authenticate";
import { bodyParserAppError, bodyParserError, logBodyParserError } from "../../../middleware/error-handler";
import { rateLimiter } from "../../../middleware/rate-limiter";
import { createFailureLimiter, type FailureLimitOptions } from "../../../middleware/require-ops-access";
import { validateRequest } from "../../../middleware/validate-request";
import { AppError } from "../../../shared/errors/AppError";
import { ageDeclarationSchema, creditGuardianConsentRequestSchema, paymentsQuerySchema } from "../billing.schemas";
import { CREDIT_HISTORY_DEFAULT_LIMIT } from "./creditHistory";
import type { BillingCreditDeps } from "../billingDeps";
import { asyncHandler, requireUser, routeParam } from "../routeHelpers";
import { creditsDisabledError, requireCreditGate, setRequestCreditGate, type CreditGateService } from "./creditCheckoutService";
import { creditCheckoutAbortSchema, creditCheckoutConfirmSchema, creditCheckoutStartSchema } from "./credits.schemas";

/**
 * 선불 크레딧 충전 결제 API(C2, docs/API_SPEC.md "선불 크레딧 C2"). requireEntitlement는 붙이지 않는다(만료 사용자도 충전할 수 있어야 한다).
 * 체인: authenticate → rateLimiter → requireCreditsOpen → validate → handler.
 * checkout-preview만 닫혀 있어도 200 `{ available: false }`(웹이 충전 CTA를 숨기는 데 쓴다). 나머지는 닫혀 있으면 403 `credits_disabled`.
 */

export function createRequireCreditsOpen(gate: CreditGateService): RequestHandler {
  return async function requireCreditsOpen(req: Request, _res: Response, next: NextFunction): Promise<void> {
    const result = await gate.check(requireUser(req).id);
    if (!result.open) {
      next(creditsDisabledError());
      return;
    }
    setRequestCreditGate(req, result);
    next();
  };
}

export function createCreditCheckoutRouter(credits: BillingCreditDeps): Router {
  const router = Router();
  const requireCreditsOpen = createRequireCreditsOpen(credits.gate);

  router.get(
    "/billing/credits/checkout-preview",
    authenticate,
    rateLimiter,
    asyncHandler(async (req, res) => {
      const user = requireUser(req);
      const gate = await credits.gate.check(user.id);
      const body: CreditCheckoutPreviewResponse = gate.open ? await credits.checkout.preview(user, gate) : { available: false };
      res.status(200).json(body);
    }),
  );

  // 크레딧 사용 내역(11B). 게이트 없음 — 판매가 닫혀 있어도 이미 받은 크레딧의 내역은 본다(API_SPEC).
  router.get(
    "/billing/credits/history",
    authenticate,
    rateLimiter,
    asyncHandler(async (req, res) => {
      const parsed = paymentsQuerySchema.safeParse(req.query);
      if (!parsed.success) throw new AppError("validation_error", "요청 형식이 올바르지 않습니다.", 400);
      const user = requireUser(req);
      res.status(200).json(
        await credits.history.list(user.id, { cursor: parsed.data.cursor ?? null, limit: parsed.data.limit ?? CREDIT_HISTORY_DEFAULT_LIMIT }),
      );
    }),
  );

  // 충전 화면의 나이 신고. 구독용 `/billing/age-declaration`은 구독 판매 게이트로 닫혀 있어 크레딧만 먼저 열 때 쓸 수 없다.
  // 저장 규칙(미성년 → 성인 재신고 409)은 구독과 같은 서비스가 지킨다.
  router.post(
    "/billing/credits/age-declaration",
    authenticate,
    rateLimiter,
    requireCreditsOpen,
    validateRequest(ageDeclarationSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof ageDeclarationSchema>;
      res.status(200).json(await credits.ageDeclaration.declare(requireUser(req), body.declaration));
    }),
  );

  // 충전 1건 보호자 동의(만 19세 미만, L1 §6B.8). 구독용 `/billing/guardian-consents`와 따로 받는다 — 구독이 닫혀 있어도 충전이 열려 있으면 된다.
  router.post(
    "/billing/credits/guardian-consents",
    authenticate,
    rateLimiter,
    requireCreditsOpen,
    validateRequest(creditGuardianConsentRequestSchema),
    asyncHandler(async (req, res) => {
      const { packId, ...input } = req.body as z.infer<typeof creditGuardianConsentRequestSchema>;
      const { created, body } = await credits.guardian.request(requireUser(req), requireCreditGate(req), packId, input);
      res.status(created ? 201 : 200).json(body);
    }),
  );

  router.get(
    "/billing/credits/guardian-consents/current",
    authenticate,
    rateLimiter,
    requireCreditsOpen,
    asyncHandler(async (req, res) => {
      res.status(200).json(await credits.guardian.current(requireUser(req), requireCreditGate(req)));
    }),
  );

  router.post(
    "/billing/credits/checkout/start",
    authenticate,
    rateLimiter,
    requireCreditsOpen,
    validateRequest(creditCheckoutStartSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof creditCheckoutStartSchema>;
      res.status(200).json(await credits.checkout.start(requireUser(req), requireCreditGate(req), body));
    }),
  );

  router.post(
    "/billing/credits/checkout/confirm",
    authenticate,
    rateLimiter,
    requireCreditsOpen,
    validateRequest(creditCheckoutConfirmSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof creditCheckoutConfirmSchema>;
      res.status(200).json(await credits.checkout.confirm(requireUser(req), requireCreditGate(req), body));
    }),
  );

  // 결제 중단 기록은 닫혀 있어도 받는다(열려 있던 동안 만든 pending 주문을 정리해야 한다). 토스를 부르지 않는다.
  router.post(
    "/billing/credits/checkout/abort",
    authenticate,
    rateLimiter,
    validateRequest(creditCheckoutAbortSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof creditCheckoutAbortSchema>;
      res.status(200).json(
        await credits.checkout.abort(requireUser(req), {
          creditOrderId: body.creditOrderId,
          ...(body.orderId !== undefined ? { orderId: body.orderId } : {}),
          ...(body.code !== undefined ? { code: body.code } : {}),
          ...(body.message !== undefined ? { message: body.message } : {}),
        }),
      );
    }),
  );

  router.get(
    "/billing/credits/orders/:orderId",
    authenticate,
    rateLimiter,
    requireCreditsOpen,
    asyncHandler(async (req, res) => {
      const orderId = routeParam(req, "orderId");
      if (!/^cr_[0-9a-f]{32}$/.test(orderId)) throw new AppError("credit_order_not_found", "충전 주문을 찾지 못했어요.", 404);
      res.status(200).json(await credits.checkout.getOrder(requireUser(req), requireCreditGate(req), orderId));
    }),
  );

  return router;
}

/**
 * 충전 결제 웹훅 수신(`POST /api/billing/credits/webhook`). 기존 토스 웹훅 라우터와 같은 규칙:
 * 전역 express.json보다 앞(원문 바이트 서명 검증, express.raw 64KB), 시크릿 없으면 503, 실패(401·400·413)만 IP별로 센다.
 */
export const CREDIT_WEBHOOK_PATH = "/api/billing/credits/webhook";
export const CREDIT_WEBHOOK_FAILURE_LIMIT: FailureLimitOptions = { maxFailures: 100, windowMs: 60_000 };

export function createCreditWebhookRouter(credits: BillingCreditDeps, limit: FailureLimitOptions = CREDIT_WEBHOOK_FAILURE_LIMIT): Router {
  const router = Router();
  const failures = createFailureLimiter(limit);

  function failureStatus(req: Request, error: AppError): AppError {
    return failures.recordFailure(req.ip ?? "unknown") ? new AppError("rate_limited", "요청이 너무 많습니다. 잠시 후 다시 시도해주세요.", 429) : error;
  }

  router.post(
    CREDIT_WEBHOOK_PATH,
    express.raw({ type: () => true, limit: "64kb" }),
    asyncHandler(async (req, res) => {
      if (!credits.webhook.enabled) throw new AppError("webhook_unavailable", "사용할 수 없습니다.", 503);
      const raw: unknown = req.body;
      const rawBody = Buffer.isBuffer(raw) ? raw : Buffer.alloc(0);
      try {
        await credits.webhook.receive(rawBody, {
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
  router.use(CREDIT_WEBHOOK_PATH, parseErrors);
  return router;
}
