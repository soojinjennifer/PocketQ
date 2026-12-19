import { Router, type NextFunction, type Request, type Response } from "express";
import { isConsentCurrent, overseasStorageWithdrawalRequestSchema, type OverseasStorageWithdrawalRequestDto } from "validation";
import { createAccountWithdrawalReader } from "../../infrastructure/persistence/accountWithdrawalRepository";
import { ConsentStoreUnavailableError, createConsentRepository } from "../../infrastructure/persistence/consentRepository";
import { getSupabaseServerClient } from "../../infrastructure/supabase/client";
import { authenticate } from "../../middleware/authenticate";
import { rateLimiter } from "../../middleware/rate-limiter";
import { validateRequest } from "../../middleware/validate-request";
import { AppError } from "../../shared/errors/AppError";
import { getRequestUser } from "../../shared/lib/request-user";
import { createOverseasStorageWithdrawalService, type OverseasStorageWithdrawalService } from "./overseasStorageWithdrawalService";

/**
 * `DELETE /api/account/unconsented` — 가입 동의 게이트에서 "삭제하고 나가기"를 고른 사용자의 계정 삭제
 * (PRD AUTH-11 D5 — `docs/prd/L1_AUTH.md` §4.1·§6).
 *
 * 1. 토큰의 사용자 id로 서버(service role)에서 사용자를 다시 읽는다. 클라이언트가 보낸 상태를 믿지 않는다.
 * 2. 웹 게이트와 같은 규칙(`validation`의 `isConsentCurrent`: 세 동의 일시와 `YYYY-MM-DD` 버전이 있음)으로 완전한 동의
 *    기록이 있는 계정이면 **버전·시각과 관계없이** 409로 거부하고 아무것도 지우지 않는다(일괄 재동의 폐지 — 구버전 동의자도 지울 수
 *    없다, `docs/legal/POLICY_2026-12.md` §5). 동의 기록이 완전하지 않으면 지운다. 그래서 게이트가 보이는 사용자는 항상 삭제할 수 있다.
 * 3. 없으면 `auth.admin.deleteUser`로 계정을 지운다. 학습 기록(`problems` 등)은 FK `on delete cascade`로 함께 지워진다.
 * 4. 204(본문 없음)로 응답한다.
 *
 * Supabase 원본 오류는 서버 로그에만 남기고 클라이언트에는 일반 메시지만 보낸다.
 */
async function handleDeleteUnconsentedAccount(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const userId = getRequestUser(req)?.id;
  if (!userId) {
    next(new AppError("unauthorized", "인증이 필요합니다.", 401));
    return;
  }

  const admin = getSupabaseServerClient().auth.admin;

  const { data, error: readError } = await admin.getUserById(userId);
  if (readError || !data.user) {
    console.error("[account.router] getUserById 실패", readError);
    next(new AppError("internal_error", "계정 정보를 확인하지 못했습니다.", 500));
    return;
  }

  if (isConsentCurrent(data.user.user_metadata)) {
    next(new AppError("conflict", "이미 가입 동의가 기록된 계정입니다.", 409));
    return;
  }

  const { error: deleteError } = await admin.deleteUser(userId);
  if (deleteError) {
    console.error("[account.router] deleteUser 실패", deleteError);
    next(new AppError("internal_error", "계정 정보를 삭제하지 못했습니다.", 500));
    return;
  }

  res.status(204).end();
}

/** 계정 관리 라우터 의존성. createApp이 기본값을 만들고 테스트는 fake로 바꿔 끼운다. */
export interface AccountRouterDeps {
  /** 해외 서버 저장 동의 철회(=계정 삭제, 정책 2026-12 P1b). */
  storageWithdrawal: OverseasStorageWithdrawalService;
}

/** 운영 기본 구성: 결제 상태는 결제 저장소(DB 활성화 전에는 "없음"), 동의 기록은 `consent_events`, 삭제는 Supabase 관리자 API. */
export function createDefaultAccountDeps(): AccountRouterDeps {
  return {
    storageWithdrawal: createOverseasStorageWithdrawalService({
      reader: createAccountWithdrawalReader(),
      consent: createConsentRepository(),
      async deleteUser(userId) {
        const { error } = await getSupabaseServerClient().auth.admin.deleteUser(userId);
        if (error) throw new Error(`deleteUser 실패(${typeof error.code === "string" ? error.code : "unknown"})`);
      },
    }),
  };
}

function requireUserId(req: Request): string {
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
        next(new AppError("internal_unavailable", "지금은 철회를 처리할 수 없어요. 잠시 후 다시 시도해 주세요.", 503));
        return;
      }
      console.error("[account.router] 처리 실패", error instanceof Error ? error.message : "unknown");
      next(new AppError("internal_error", "요청을 처리하지 못했습니다.", 500));
    });
  };
}

/**
 * 계정 관리 라우터. AI 어댑터를 쓰지 않는다.
 * - `DELETE /api/account/unconsented`: 가입 동의 게이트의 "삭제하고 나가기"
 * - `GET /api/account/overseas-storage-withdrawal/preview`: 해외 서버 저장 동의 철회 가능 여부 `200 OverseasStorageWithdrawalPreview`
 * - `POST /api/account/overseas-storage-withdrawal` `{ idempotencyKey }`: 철회 기록 후 계정 삭제 `204` /
 *   막힘 `409 withdrawal_blocked { reason }` / 동의 저장소·결제 상태 확인 불가 `503` / 삭제 실패 `500`
 *   (두 경로 모두 요청 제한 `rateLimiter`)
 */
export function createAccountRouter(deps: AccountRouterDeps = createDefaultAccountDeps()): Router {
  const router = Router();

  router.delete("/account/unconsented", authenticate, rateLimiter, (req, res, next) =>
    handleDeleteUnconsentedAccount(req, res, next),
  );

  router.get(
    "/account/overseas-storage-withdrawal/preview",
    authenticate,
    rateLimiter,
    handle(async (req, res) => {
      res.status(200).json(await deps.storageWithdrawal.preview(requireUserId(req)));
    }),
  );

  router.post(
    "/account/overseas-storage-withdrawal",
    authenticate,
    rateLimiter,
    validateRequest(overseasStorageWithdrawalRequestSchema),
    handle(async (req, res) => {
      const body = req.body as OverseasStorageWithdrawalRequestDto;
      await deps.storageWithdrawal.withdraw(requireUserId(req), body.idempotencyKey);
      res.status(204).end();
    }),
  );

  return router;
}
