import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { CheckoutAvailability } from "../modules/billing/checkoutAvailability";
import { setRequestBillingGate } from "../modules/billing/billingContext";
import { AppError } from "../shared/errors/AppError";

/**
 * 결제 열림 게이트(오너 결정 Q-O1). 닫혀 있으면 토스·DB 쓰기 전에 끊는다.
 * - 사용자 결제 API: 403 `billing_unavailable`
 * - 공개 보호자 토큰 API: 404 `guardian_token_invalid`(결제가 닫힌 동안 링크가 있는지조차 알려 주지 않는다)
 * 열려 있으면 게이트(키·설정)를 요청에 붙인다 — 핸들러는 `getRequestBillingGate(req)`로 꺼낸다.
 */
function createGate(availability: CheckoutAvailability, closedError: () => AppError): RequestHandler {
  return async function requireBillingOpen(req: Request, _res: Response, next: NextFunction): Promise<void> {
    let gate;
    try {
      gate = await availability.check();
    } catch (error) {
      console.error("[requireBillingOpen] 결제 열림 판정 실패 — 닫힘으로 봅니다", error instanceof Error ? error.message : "unknown");
      next(closedError());
      return;
    }
    if (!gate.open) {
      next(closedError());
      return;
    }
    setRequestBillingGate(req, gate);
    next();
  };
}

export function createRequireBillingOpen(availability: CheckoutAvailability): RequestHandler {
  return createGate(availability, () => new AppError("billing_unavailable", "지금은 구독을 신청할 수 없어요.", 403));
}

export function createRequireBillingOpenPublic(availability: CheckoutAvailability): RequestHandler {
  return createGate(availability, () => new AppError("guardian_token_invalid", "링크를 찾을 수 없어요.", 404));
}
