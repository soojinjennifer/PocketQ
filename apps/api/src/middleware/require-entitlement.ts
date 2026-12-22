import type { NextFunction, Request, RequestHandler, Response } from "express";
import { setRequestBasicUse, setRequestCreditMode } from "../modules/billing/credits/requestCreditMode";
import { entitlementService, type AiAccess, type EntitlementService } from "../modules/billing/getEntitlement";
import { AppError } from "../shared/errors/AppError";
import { getRequestUser } from "../shared/lib/request-user";

/**
 * AI를 호출하는 라우트의 이용 권한 게이트(L1_BILLING §3.4). `authenticate` 바로 뒤, 업로드·검증·SSE 헤더보다 앞에 둔다 —
 * SSE 라우트(solve·resume)도 스트림을 열기 전에 JSON 402를 돌려준다.
 *
 * - 권한 없음(expired) → 402 `subscription_required`. message는 사유별 문구, `details: { reason }`(V-5 — 웹은 `reason === "credits_exhausted"`
 *   일 때만 분기해 크레딧 부족 팝업 BILL-12D를 띄우고, 그 밖의 사유는 같은 결제 유도 팝업이다(2026-12-22))
 * - 판정 조회 실패(DB 일시 오류, 체험 시각을 알 수 없음 등) → **허용** + console.error(오너 결정 O2)
 * - 선불 크레딧(C1): credit 판정이면 요청에 크레딧 모드를 붙이고 통과한다(차감은 핸들러가 문제를 확인한 뒤 한다).
 *   `perProblem`이 true인 라우트(문제 단위: 줄 인식·진단·풀이·이어풀기·질문·추천 질문)는 크레딧 부족(credits_exhausted)이어도
 *   통과시킨다 — 이미 차감된 문제는 잔액 0이어도 계속 쓸 수 있어서, 차감 여부를 아는 핸들러가 402를 정한다.
 *   크레딧 스위치가 꺼져 있으면 credits_exhausted가 나오지 않으므로 두 변형은 기존 동작과 같다.
 */
export interface RequireEntitlementOptions {
  perProblem?: boolean;
}

export function createRequireEntitlement(service: EntitlementService, { perProblem = false }: RequireEntitlementOptions = {}): RequestHandler {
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
      if (perProblem && access.mode) {
        setRequestCreditMode(req, access.mode);
        next();
        return;
      }
      next(new AppError("subscription_required", access.message, 402, { reason: access.reason }));
      return;
    }
    if (access.mode) setRequestCreditMode(req, access.mode);
    else if (access.basicUse) setRequestBasicUse(req, access.basicUse);
    next();
  };
}

/** 운영 기본 미들웨어(기본 판정 서비스). 새 문제를 만드는 인식(recognize)이 쓴다 — 크레딧 부족이면 402. */
export const requireEntitlement: RequestHandler = createRequireEntitlement(entitlementService);

/** 문제 단위 AI 라우트 6개용(C1). 크레딧 부족이어도 통과 — 핸들러의 차감 단계가 이미 차감된 문제인지 보고 402를 정한다. */
export const requireEntitlementPerProblem: RequestHandler = createRequireEntitlement(entitlementService, { perProblem: true });
