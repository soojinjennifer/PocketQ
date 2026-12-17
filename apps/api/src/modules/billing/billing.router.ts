import { Router, type NextFunction, type Request, type Response } from "express";
import type { BillingStatusResponse } from "shared-types";
import { authenticate } from "../../middleware/authenticate";
import { rateLimiter } from "../../middleware/rate-limiter";
import { AppError } from "../../shared/errors/AppError";
import { getRequestUser } from "../../shared/lib/request-user";
import type { CheckoutAvailability } from "./checkoutAvailability";
import { creditStatusService, type CreditStatusService } from "./credits/creditCharging";
import { entitlementService, type EntitlementResult, type EntitlementService } from "./getEntitlement";

export function toBillingStatusResponse(result: EntitlementResult, checkoutAvailable = false): BillingStatusResponse {
  const { decision, settings, trialEndsAt, notice, now, expiredReason } = result;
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
    checkoutAvailable,
    // V-5: expired일 때만 사유(선택 필드). 그 밖에는 키를 넣지 않는다(기존 응답 모양 유지).
    ...(decision.state === "expired" && expiredReason ? { expiredReason } : {}),
  };
}

/** 결제(구독 신청) 열림 여부. 판정 실패는 닫힘(false)으로 본다. availability가 없으면(1단계 구성) false. */
async function isCheckoutAvailable(availability: CheckoutAvailability | undefined): Promise<boolean> {
  if (!availability) return false;
  try {
    return (await availability.check()).open;
  } catch (error) {
    console.error("[billing.router] 결제 열림 판정 실패 — false로 응답합니다", error instanceof Error ? error.message : "unknown");
    return false;
  }
}

/**
 * `GET /api/billing/status` — 화면 안내용 이용 권한 상태(L1_BILLING §4.1·§8, Phase 1).
 * AI 라우트의 402 판정과 같은 서비스(`getEntitlement`)를 쓴다. 권한이 없어도 조회할 수 있어야 하므로 requireEntitlement를 붙이지 않는다.
 * Phase 2: `checkoutAvailable`(결제 열림, Q-O1)을 함께 준다.
 */
export function createBillingRouter(
  service: EntitlementService = entitlementService,
  availability?: CheckoutAvailability,
  credits: CreditStatusService = creditStatusService,
): Router {
  const router = Router();

  router.get("/billing/status", authenticate, rateLimiter, async (req: Request, res: Response, next: NextFunction) => {
    const user = getRequestUser(req);
    if (!user) {
      next(new AppError("unauthorized", "인증이 필요합니다.", 401));
      return;
    }
    try {
      const [result, checkoutAvailable] = await Promise.all([service.getEntitlement(user), isCheckoutAvailable(availability)]);
      res.status(200).json(toBillingStatusResponse(result, checkoutAvailable));
    } catch (error) {
      next(error);
    }
  });

  /**
   * `GET /api/billing/credits` — 선불 크레딧 잔액·충전권·설정(C1). 화면(C4)이 쓴다. `/status` 응답은 바꾸지 않는다.
   * 스위치가 꺼져 있어도 조회는 된다(enabled false). 크레딧 SQL 적용 전이면 잔액 0·충전권 없음.
   */
  router.get("/billing/credits", authenticate, rateLimiter, async (req: Request, res: Response, next: NextFunction) => {
    const user = getRequestUser(req);
    if (!user) {
      next(new AppError("unauthorized", "인증이 필요합니다.", 401));
      return;
    }
    try {
      res.status(200).json(await credits.getStatus(user.id));
    } catch (error) {
      next(error);
    }
  });

  return router;
}
