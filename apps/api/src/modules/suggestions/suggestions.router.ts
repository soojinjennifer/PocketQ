import { Router, type NextFunction, type Request, type Response } from "express";
import { suggestedQuestionsResponseSchema } from "validation";
import { authenticate } from "../../middleware/authenticate";
import { requireOverseasConsent } from "../../middleware/require-overseas-consent";
import { requireEntitlementPerProblem } from "../../middleware/require-entitlement";
import { rateLimiter } from "../../middleware/rate-limiter";
import { AppError } from "../../shared/errors/AppError";
import type { LLMAdapter } from "../../infrastructure/ai/adapter";
import { resolveAdapter } from "../../infrastructure/ai/resolve-adapter";
import { resolveSolutionContext } from "../../infrastructure/store/resolveSolutionContext";
import { getRequestUser } from "../../shared/lib/request-user";
import { creditCharging, type ChargeTicket } from "../billing/credits/creditCharging";

function createHandleSuggestQuestions(adapter: LLMAdapter) {
  return async function handleSuggestQuestions(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    const userId = getRequestUser(req)?.id;
    if (!userId) {
      next(new AppError("unauthorized", "인증이 필요합니다.", 401));
      return;
    }

    const { problemId } = req.params as { problemId: string };

    let ticket: ChargeTicket | null = null;
    try {
      const { problem, solution, grade } = resolveSolutionContext(problemId, userId);
      // 선불 크레딧(C1): 문제를 확인한 뒤 예약 — 성공 응답 뒤 확정, 오류면 반환.
      const charge = await creditCharging.begin(req, { problemId, route: "suggestions" });
      if (!charge.ok) throw charge.error;
      ticket = charge.ticket;
      const questions = await adapter.suggestQuestions({ problem, solution, grade });
      res.status(200).json(suggestedQuestionsResponseSchema.parse({ questions }));
      await ticket.commit();
    } catch (error) {
      await ticket?.release("error");
      next(error);
    }
  };
}

/** `createChatRouter`와 동일한 이유로 adapter를 주입 가능하게 한다. */
export function createSuggestionsRouter(adapter: LLMAdapter = resolveAdapter()): Router {
  const router = Router();

  router.post(
    "/problems/:problemId/suggestions",
    authenticate,
    // 국외 이전 동의 게이트(P1b): 이용 권한·크레딧·SSE 헤더보다 앞.
    requireOverseasConsent,
    requireEntitlementPerProblem,
    rateLimiter,
    createHandleSuggestQuestions(adapter),
  );

  return router;
}
