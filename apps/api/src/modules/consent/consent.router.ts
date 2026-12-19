import { Router, type NextFunction, type Request, type Response } from "express";
import { recordConsentsRequestSchema, type RecordConsentsRequestDto } from "validation";
import { ConsentStoreUnavailableError, createConsentRepository } from "../../infrastructure/persistence/consentRepository";
import { getSupabaseServerClient } from "../../infrastructure/supabase/client";
import { authenticate } from "../../middleware/authenticate";
import { rateLimiter } from "../../middleware/rate-limiter";
import { validateRequest } from "../../middleware/validate-request";
import { AppError } from "../../shared/errors/AppError";
import { getRequestUser } from "../../shared/lib/request-user";
import { createConsentService, type ConsentService } from "./consentService";

/**
 * 동의 이력 API(POLICY §5).
 * - `POST /api/consents`: 본인 동의·거부·철회 기록. 같은 `idempotencyKey`의 재시도는 한 번만 남는다(200, duplicate=true).
 * - `GET /api/consents/me`: 유형별(국외 이전은 묶음별) 마지막 기록.
 * - `POST /api/consents/signup-sync`: 서버가 `user_metadata`의 가입 동의를 다시 읽어 12/30 이후 개정본 동의를 기록한다(본문 없음).
 * 테이블이 없으면(마이그레이션 적용 전) 503. 응답·로그에 다른 사용자 정보는 싣지 않는다.
 */
export interface ConsentDeps {
  service: ConsentService;
  /** 서버(service role)에서 다시 읽은 `user_metadata`. 클라이언트가 보낸 값을 믿지 않는다. */
  loadUserMetadata(userId: string): Promise<unknown>;
}

export function createDefaultConsentDeps(): ConsentDeps {
  return {
    service: createConsentService(createConsentRepository()),
    async loadUserMetadata(userId) {
      const { data, error } = await getSupabaseServerClient().auth.admin.getUserById(userId);
      if (error || !data.user) throw new Error("사용자 정보를 읽지 못했습니다");
      return data.user.user_metadata;
    },
  };
}

function userIdOf(req: Request): string {
  const id = getRequestUser(req)?.id;
  if (!id) throw new AppError("unauthorized", "인증이 필요합니다.", 401);
  return id;
}

function handle(work: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    work(req, res).catch((error: unknown) => {
      if (error instanceof AppError) {
        next(error);
        return;
      }
      if (error instanceof ConsentStoreUnavailableError) {
        next(new AppError("internal_unavailable", "지금은 동의 내용을 저장할 수 없어요.", 503));
        return;
      }
      console.error("[consent.router] 처리 실패", error instanceof Error ? error.message : "unknown");
      next(new AppError("internal_error", "동의 내용을 처리하지 못했습니다.", 500));
    });
  };
}

export function createConsentRouter(deps: ConsentDeps = createDefaultConsentDeps()): Router {
  const router = Router();

  router.post(
    "/consents",
    authenticate,
    rateLimiter,
    validateRequest(recordConsentsRequestSchema),
    handle(async (req, res) => {
      const body = req.body as RecordConsentsRequestDto;
      res.status(200).json(await deps.service.record(userIdOf(req), body));
    }),
  );

  router.get(
    "/consents/me",
    authenticate,
    handle(async (req, res) => {
      res.status(200).json(await deps.service.status(userIdOf(req)));
    }),
  );

  router.post(
    "/consents/signup-sync",
    authenticate,
    rateLimiter,
    handle(async (req, res) => {
      const userId = userIdOf(req);
      const metadata = await deps.loadUserMetadata(userId);
      res.status(200).json(await deps.service.syncSignup(userId, metadata));
    }),
  );

  return router;
}
