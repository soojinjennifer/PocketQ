import type { NextFunction, Request, RequestHandler, Response } from "express";
import { entitlementService, type AiAccess, type EntitlementService } from "../modules/billing/getEntitlement";
import { AppError } from "../shared/errors/AppError";
import { getRequestUser } from "../shared/lib/request-user";

/**
 * AI를 호출하는 라우트의 이용 권한 게이트(L1_BILLING §3.4). `authenticate` 바로 뒤, 업로드·검증·SSE 헤더보다 앞에 둔다 —
 * SSE 라우트(solve·resume)도 스트림을 열기 전에 JSON 402를 돌려준다.
 *
 * - 권한 없음(expired) → 402 `subscription_required`. message는 사유별 문구, `details: { reason }`(V-5 — 웹은 분기하지 않는다)
 * - 판정 조회 실패(DB 일시 오류, 체험 시각을 알 수 없음 등) → **허용** + console.error(오너 결정 O2)
 */
export function createRequireEntitlement(service: EntitlementService): RequestHandler {
  return async function requireEntitlement(req: Request, _res: Response, next: NextFunction): Promise<void> {
    const user = getRequestUser(req);
    if (!user) {
      next(new AppError("unauthorized", "인증이 필요합니다.", 401));
      return;
    }
    let access: AiAccess;
    try {
      access = await service.checkAiAccess(user);
    } catch (error) {
      console.error("[requireEntitlement] 이용 권한 판정 실패 — 요청을 허용합니다", error);
      next();
      return;
    }
    if (!access.allowed) {
      next(new AppError("subscription_required", access.message, 402, { reason: access.reason }));
      return;
    }
    next();
  };
}

/** 운영 기본 미들웨어(기본 판정 서비스). AI 라우트 7개가 쓴다. */
export const requireEntitlement: RequestHandler = createRequireEntitlement(entitlementService);
