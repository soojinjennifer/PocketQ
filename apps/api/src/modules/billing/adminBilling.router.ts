import { Router } from "express";
import type { z } from "zod";
import { authenticate } from "../../middleware/authenticate";
import { createRateLimiter } from "../../middleware/rate-limiter";
import { createRequireAdminToken, createRequireAdminUser } from "../../middleware/require-ops-access";
import { validateRequest } from "../../middleware/validate-request";
import type { BillingPhase2Deps } from "./billingDeps";
import { adminRefundSchema } from "./billing.schemas";
import { creditAdjustSchema, creditRefundQuoteSchema, creditRefundSchema } from "./credits/credits.schemas";
import { asyncHandler, requireUser } from "./routeHelpers";

/**
 * 관리자 수동 환불(L1 §8 `POST /admin/billing/refund`, DQ-6). UI 없음 — curl/스크립트로만 쓴다.
 * 인증: `X-Admin-Token: ${BILLING_ADMIN_TOKEN}` **그리고** `Authorization: Bearer <관리자 Supabase JWT>` **그리고** 사용자 id가
 * `BILLING_ADMIN_USER_IDS`에 있어야 한다. 토큰·허용 목록이 비면 닫힘(401). 모든 호출은 `[billing-admin]` 로그로 남는다(서비스).
 */
export function createAdminBillingRouter(deps: BillingPhase2Deps): Router {
  const router = Router();
  const { adminToken, adminUserIds } = deps.access;
  // 토큰 검사를 먼저 한다(실패만 세서 429). 토큰이 맞은 뒤의 호출량 제한은 사용자 기준(관리자 본인).
  const adminLimiter = createRateLimiter({ max: 20, windowMs: 60_000 });

  router.post(
    "/admin/billing/refund",
    createRequireAdminToken(adminToken, adminUserIds),
    authenticate,
    adminLimiter,
    createRequireAdminUser(adminUserIds),
    validateRequest(adminRefundSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof adminRefundSchema>;
      res.status(200).json(await deps.refund.adminRefund(requireUser(req), body));
    }),
  );

  // 선불 크레딧 C2: 관리자 조정·충전 환불 견적·환불(같은 3중 인증·호출량 제한, `[billing-admin]` 로그는 서비스).
  const adminChain = [createRequireAdminToken(adminToken, adminUserIds), authenticate, adminLimiter, createRequireAdminUser(adminUserIds)];
  router.post(
    "/admin/billing/credits/adjust",
    ...adminChain,
    validateRequest(creditAdjustSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof creditAdjustSchema>;
      res.status(200).json(await deps.credits.admin.adjust(requireUser(req), body));
    }),
  );
  router.post(
    "/admin/billing/credits/refund-quote",
    ...adminChain,
    validateRequest(creditRefundQuoteSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof creditRefundQuoteSchema>;
      res.status(200).json(
        await deps.credits.admin.quote(requireUser(req), { orderId: body.orderId, kind: body.kind, ...(body.requestedAt !== undefined ? { requestedAt: body.requestedAt } : {}) }),
      );
    }),
  );
  router.post(
    "/admin/billing/credits/refund",
    ...adminChain,
    validateRequest(creditRefundSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof creditRefundSchema>;
      res.status(200).json(
        await deps.credits.admin.refund(requireUser(req), {
          orderId: body.orderId,
          kind: body.kind,
          requestedAt: body.requestedAt,
          reason: body.reason,
          idempotencyKey: body.idempotencyKey,
          ...(body.expectedAmount !== undefined ? { expectedAmount: body.expectedAmount } : {}),
          ...(body.amount !== undefined ? { amount: body.amount } : {}),
          ...(body.reclaim !== undefined ? { reclaim: body.reclaim } : {}),
        }),
      );
    }),
  );
  return router;
}
