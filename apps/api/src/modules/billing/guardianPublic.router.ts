import { Router, type NextFunction, type Request, type Response } from "express";
import type { z } from "zod";
import { createRateLimiter } from "../../middleware/rate-limiter";
import { createRequireBillingOpenPublic } from "../../middleware/require-billing-open";
import { validateRequest } from "../../middleware/validate-request";
import { requestMeta } from "./billingContext";
import type { BillingPhase2Deps } from "./billingDeps";
import { guardianDecisionSchema } from "./billing.schemas";
import { asyncHandler, requireGate, routeParam } from "./routeHelpers";

export const GUARDIAN_PUBLIC_RATE_LIMIT = { max: 20, windowMs: 10 * 60 * 1000 } as const;

/**
 * 보호자 공개 API(로그인 없음, 토큰 = 권한, L1 §4.5·§8).
 * 체인: no-store 헤더 → IP rate limit(20회/10분) → requireBillingOpenPublic(닫힘 404) → validate → handler.
 * 예외: revoke는 결제 열림 게이트를 타지 않는다(최종 QA M-1, 오너 승인 2026-12-09). 정기결제는 `checkout_opens_at`과
 * 무관하게 돌아가므로, 결제를 긴급히 닫은 동안에도 보호자는 언제든 철회할 수 있어야 한다(L1 §4.5, 구독 해지 라우터와 같은 원칙).
 * revoke는 토스 키·결제 설정을 쓰지 않고 DB 상태만 바꾼다(해지 예약). 조회·결정은 새 결제를 여는 동작이라 계속 게이트를 탄다.
 * - `GET /guardian-consents/:token`, `POST /guardian-consents/:token/decision`의 :token은 **동의 토큰**
 * - `POST /guardian-consents/:token/revoke`의 :token은 **철회 토큰**(동의 완료 안내 메일 링크, 또는 승인 응답의 revokeToken으로 한 번 받는다 — Q-16 A안)
 * 응답에 보호자·학생 전체 이메일, 동의 토큰 원문을 넣지 않는다(예외: 승인 응답의 철회 토큰 1회). 캐시·Referer로 토큰이 새지 않도록 헤더를 건다.
 */
export function createGuardianPublicRouter(deps: BillingPhase2Deps, options: { nowMs?: () => number } = {}): Router {
  const router = Router();
  const requireOpen = createRequireBillingOpenPublic(deps.availability);
  const ipLimiter = createRateLimiter({
    ...GUARDIAN_PUBLIC_RATE_LIMIT,
    keyOf: (req) => `guardian:${req.ip ?? "unknown"}`,
    ...(options.nowMs ? { nowMs: options.nowMs } : {}),
  });

  function privacyHeaders(_req: Request, res: Response, next: NextFunction): void {
    res.set("Cache-Control", "no-store");
    res.set("Referrer-Policy", "no-referrer");
    next();
  }

  router.get(
    "/guardian-consents/:token",
    privacyHeaders,
    ipLimiter,
    requireOpen,
    asyncHandler(async (req, res) => {
      res.status(200).json(await deps.guardian.view(routeParam(req, "token"), requireGate(req)));
    }),
  );

  router.post(
    "/guardian-consents/:token/decision",
    privacyHeaders,
    ipLimiter,
    requireOpen,
    validateRequest(guardianDecisionSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof guardianDecisionSchema>;
      res.status(200).json(await deps.guardian.decide(routeParam(req, "token"), requireGate(req), body, requestMeta(req)));
    }),
  );

  router.post(
    "/guardian-consents/:token/revoke",
    privacyHeaders,
    ipLimiter,
    asyncHandler(async (req, res) => {
      res.status(200).json(await deps.guardian.revoke(routeParam(req, "token"), requestMeta(req)));
    }),
  );

  return router;
}
