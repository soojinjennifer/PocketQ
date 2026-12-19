import { Router } from "express";
import type { z } from "zod";
import { authenticate } from "../../middleware/authenticate";
import { rateLimiter } from "../../middleware/rate-limiter";
import { validateRequest } from "../../middleware/validate-request";
import { AppError } from "../../shared/errors/AppError";
import type { BillingPhase2Deps } from "./billingDeps";
import { cancelImmediateSchema, cardChangeConfirmSchema, paymentsQuerySchema } from "./billing.schemas";
import { asyncHandler, requireUser } from "./routeHelpers";

/**
 * 구독 관리·해지·해지 취소·결제내역·카드 변경 API(결제 Phase 3-1, 계획 §2.4). requireEntitlement·requireBillingOpen은 붙이지 않는다 —
 * 결제를 긴급히 닫아도 해지·내역 조회는 되어야 한다(사용자 권리, 위험 R8). 카드 변경은 서비스가 env 설정(토스 키)을 확인한다.
 * 체인: authenticate → rateLimiter → validate → handler. 해지·해지 취소·카드 변경 시작은 본문을 쓰지 않는다(보내도 무시).
 */
export function createSubscriptionRouter(deps: BillingPhase2Deps): Router {
  const router = Router();

  router.get(
    "/billing/subscription",
    authenticate,
    rateLimiter,
    asyncHandler(async (req, res) => {
      res.status(200).json(await deps.management.get(requireUser(req)));
    }),
  );

  router.post(
    "/billing/cancel",
    authenticate,
    rateLimiter,
    asyncHandler(async (req, res) => {
      res.status(200).json(await deps.management.cancel(requireUser(req)));
    }),
  );

  router.post(
    "/billing/cancel/undo",
    authenticate,
    rateLimiter,
    asyncHandler(async (req, res) => {
      res.status(200).json(await deps.management.undoCancel(requireUser(req)));
    }),
  );

  /**
   * 정책 2026-12 P1 즉시 중도해지·환불. 플래그(USER_IMMEDIATE_REFUND_ENABLED)가 꺼져 있으면 본문 검사보다 먼저 404
   * `immediate_refund_unavailable`. 자동갱신 해지(`/billing/cancel`)와는 다른 상태 전이다(refunded, 해지 취소 불가).
   */
  router.get(
    "/billing/refund-quote",
    authenticate,
    rateLimiter,
    asyncHandler(async (req, res) => {
      res.status(200).json(await deps.basicRefund.quote(requireUser(req)));
    }),
  );

  router.post(
    "/billing/cancel-immediate",
    authenticate,
    rateLimiter,
    asyncHandler(async (req, res) => {
      const user = requireUser(req);
      if (!deps.basicRefund.enabled) {
        // 본문 검사 전에 닫힘을 알린다(서비스도 같은 404를 던진다).
        await deps.basicRefund.cancelImmediate(user, "");
        return;
      }
      const parsed = cancelImmediateSchema.safeParse(req.body);
      if (!parsed.success) throw new AppError("validation_error", "요청 형식이 올바르지 않습니다.", 400);
      res.status(200).json(await deps.basicRefund.cancelImmediate(user, parsed.data.idempotencyKey, {
          ...(parsed.data.expectedAmount !== undefined ? { amount: parsed.data.expectedAmount } : {}),
          ...(parsed.data.expectedBasis !== undefined ? { basis: parsed.data.expectedBasis } : {}),
        }));
    }),
  );

  router.get(
    "/billing/payments",
    authenticate,
    rateLimiter,
    asyncHandler(async (req, res) => {
      const parsed = paymentsQuerySchema.safeParse(req.query);
      if (!parsed.success) throw new AppError("validation_error", "요청 형식이 올바르지 않습니다.", 400);
      res.status(200).json(await deps.history.list(requireUser(req), parsed.data.cursor, parsed.data.limit));
    }),
  );

  router.post(
    "/billing/card/change/start",
    authenticate,
    rateLimiter,
    asyncHandler(async (req, res) => {
      res.status(200).json(await deps.cardChange.start(requireUser(req)));
    }),
  );

  router.post(
    "/billing/card/change/confirm",
    authenticate,
    rateLimiter,
    validateRequest(cardChangeConfirmSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof cardChangeConfirmSchema>;
      res.status(200).json(await deps.cardChange.confirm(requireUser(req), body));
    }),
  );

  return router;
}
