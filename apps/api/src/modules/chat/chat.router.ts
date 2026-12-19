import { Router, type NextFunction, type Request, type Response } from "express";
import { chatRequestSchema, chatResponseSchema, type ChatRequestDto } from "validation";
import { authenticate } from "../../middleware/authenticate";
import { requireOverseasConsent } from "../../middleware/require-overseas-consent";
import { requireEntitlementPerProblem } from "../../middleware/require-entitlement";
import { rateLimiter } from "../../middleware/rate-limiter";
import { validateRequest } from "../../middleware/validate-request";
import { AppError } from "../../shared/errors/AppError";
import type { LLMAdapter } from "../../infrastructure/ai/adapter";
import { resolveAdapter } from "../../infrastructure/ai/resolve-adapter";
import { problemRepository } from "../../infrastructure/persistence/problemRepository";
import { resolveSolutionContext } from "../../infrastructure/store/resolveSolutionContext";
import { getRequestUser } from "../../shared/lib/request-user";
import { creditCharging, type ChargeTicket } from "../billing/credits/creditCharging";
import { env } from "../../config/env";
import { buildChatFigureContext, capChatHistory } from "./chatContext";

/** chat 라우터 주입 옵션(테스트·운영 공통). */
export interface ChatRouteOptions {
  /** 기본값 `env.figuresEnabled`. off면 history 절단·도형 맥락 모두 없음 — `adapter.chat` 인자가 기존과 같다. */
  figuresEnabled?: boolean;
}

function createHandleChat(adapter: LLMAdapter, figuresEnabled: boolean) {
  return async function handleChat(req: Request, res: Response, next: NextFunction): Promise<void> {
    const { problemId } = req.params as { problemId: string };
    const { question, history, figureContext } = req.body as ChatRequestDto;

    const userId = getRequestUser(req)?.id;
    if (!userId) {
      next(new AppError("unauthorized", "인증이 필요합니다.", 401));
      return;
    }

    let ticket: ChargeTicket | null = null;
    try {
      // 장부 §8.16 B-1(on 전용): 학생이 보고 있는 결과(`figureContext.source`)가 오면 그 결과를 우선한다. off거나 source가
      // 없으면 인자를 넘기지 않는다 — 기존 solve 우선 순서 그대로다.
      const requestedSource = figuresEnabled ? figureContext?.source : undefined;
      const context =
        requestedSource !== undefined
          ? resolveSolutionContext(problemId, userId, requestedSource)
          : resolveSolutionContext(problemId, userId);
      const { problem, solution, grade } = context;

      // 선불 크레딧(C1): 문제를 확인한 뒤 예약(+ 문제당 질문 상한, DC-3) — 성공 응답 뒤 확정, 오류면 반환.
      const charge = await creditCharging.begin(req, { problemId, route: "chat", chat: true });
      if (!charge.ok) throw charge.error;
      ticket = charge.ticket;

      // 요청한 결과가 없어 다른 결과로 fallback했으면, 학생이 본 단계 번호는 그 결과의 단계가 아니므로 최종(null)으로 본다.
      const step = requestedSource !== undefined && requestedSource !== context.solutionSource ? null : (figureContext?.step ?? null);

      // Stage 5(on 전용): history 상한(S5-D5)과 검증 도형 맥락(S5-D6). 도형은 서버 메모리 값만 — 요청에서 받지 않는다.
      const chatFigureContext = figuresEnabled ? buildChatFigureContext(solution, context.figures, step) : null;
      const answerMd = await adapter.chat({
        problem,
        solution,
        history: figuresEnabled ? capChatHistory(history) : history,
        question,
        grade,
        ...(chatFigureContext ? { figureContext: chatFigureContext } : {}),
      });

      // 질문/답변 한 턴을 best-effort로 영구 저장한다(실패해도 throw하지 않는다).
      await problemRepository.saveChatTurn({ problemId, question, answer: answerMd });

      const responseBody = chatResponseSchema.parse({ answerMd });

      res.status(200).json(responseBody);
      await ticket.commit();
    } catch (error) {
      await ticket?.release("error");
      next(error);
    }
  };
}

/** `createSolutionsRouter`와 동일한 이유로 adapter를 주입 가능하게 한다. */
export function createChatRouter(
  adapter: LLMAdapter = resolveAdapter(),
  { figuresEnabled = env.figuresEnabled }: ChatRouteOptions = {},
): Router {
  const router = Router();

  router.post(
    "/problems/:problemId/chat",
    authenticate,
    // 국외 이전 동의 게이트(P1b): 이용 권한·크레딧·SSE 헤더보다 앞.
    requireOverseasConsent,
    requireEntitlementPerProblem,
    rateLimiter,
    validateRequest(chatRequestSchema),
    createHandleChat(adapter, figuresEnabled),
  );

  return router;
}
