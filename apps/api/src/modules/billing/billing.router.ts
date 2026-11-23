import { Router, type NextFunction, type Request, type Response } from "express";
import type { BillingStatusResponse } from "shared-types";
import { authenticate } from "../../middleware/authenticate";
import { rateLimiter } from "../../middleware/rate-limiter";
import { AppError } from "../../shared/errors/AppError";
import { getRequestUser } from "../../shared/lib/request-user";
import { entitlementService, type EntitlementResult, type EntitlementService } from "./getEntitlement";

export function toBillingStatusResponse(result: EntitlementResult): BillingStatusResponse {
  const { decision, settings, trialEndsAt, notice, now } = result;
  const subscription = decision.activeSubscription;
  return {
    entitlement: decision.state,
    canUseAi: decision.canUseAi,
    freeAccessEndAt: decision.freeAccessEnd ? decision.freeAccessEnd.toISOString() : null,
    trialEndsAt: trialEndsAt ? trialEndsAt.toISOString() : null,
    openPromoEndAt: settings.openPromoEndAt.toISOString(),
    notice: notice ? { kind: notice.kind, message: notice.message } : null,
    subscription:
      subscription?.currentPeriodEnd
        ? {
            provider: subscription.provider,
            status: subscription.status,
            currentPeriodEnd: subscription.currentPeriodEnd.toISOString(),
          }
        : null,
    serverNow: now.toISOString(),
  };
}

/**
 * `GET /api/billing/status` — 화면 안내용 이용 권한 상태(L1_BILLING §4.1·§8, Phase 1).
 * AI 라우트의 402 판정과 같은 서비스(`getEntitlement`)를 쓴다. 권한이 없어도 조회할 수 있어야 하므로 requireEntitlement를 붙이지 않는다.
 */
export function createBillingRouter(service: EntitlementService = entitlementService): Router {
  const router = Router();

  router.get("/billing/status", authenticate, rateLimiter, async (req: Request, res: Response, next: NextFunction) => {
    const user = getRequestUser(req);
    if (!user) {
      next(new AppError("unauthorized", "인증이 필요합니다.", 401));
      return;
    }
    try {
      const result = await service.getEntitlement(user);
      res.status(200).json(toBillingStatusResponse(result));
    } catch (error) {
      next(error);
    }
  });

  return router;
}
