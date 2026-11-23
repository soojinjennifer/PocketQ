import type { NextFunction, Request, Response } from "express";
import { AppError } from "../../shared/errors/AppError";
import { getRequestUser } from "../../shared/lib/request-user";
import type { AuthenticatedUser } from "../../shared/types/auth-user";
import { getRequestBillingGate, type OpenCheckoutGate } from "./billingContext";

/** 핸들러 안에서 인증 사용자·결제 게이트를 꺼낸다. 없으면 오류(체인 순서가 틀렸을 때만 일어난다). */
export function requireUser(req: Request): AuthenticatedUser {
  const user = getRequestUser(req);
  if (!user) throw new AppError("unauthorized", "인증이 필요합니다.", 401);
  return user;
}

export function requireGate(req: Request): OpenCheckoutGate {
  const gate = getRequestBillingGate(req);
  if (!gate) throw new AppError("billing_unavailable", "지금은 구독을 신청할 수 없어요.", 403);
  return gate;
}

/** async 핸들러의 예외를 errorHandler로 넘긴다. */
export function asyncHandler(handler: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    handler(req, res).catch(next);
  };
}

/** 라우트 경로 파라미터(Express 5는 string | string[] 타입). */
export function routeParam(req: Request, name: string): string {
  const value: unknown = req.params[name];
  return typeof value === "string" ? value : "";
}
