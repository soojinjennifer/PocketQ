import { Router, type NextFunction, type Request, type Response } from "express";
import type { Grade, WorkLine } from "shared-types";
import { diagnoseRequestSchema, diagnoseResponseSchema, type DiagnoseRequestDto, type DiagnoseResponseDto } from "validation";
import { env } from "../../config/env";
import { authenticate } from "../../middleware/authenticate";
import { requireOverseasConsent } from "../../middleware/require-overseas-consent";
import { requireEntitlementPerProblem } from "../../middleware/require-entitlement";
import { rateLimiter } from "../../middleware/rate-limiter";
import { validateRequest } from "../../middleware/validate-request";
import { AppError } from "../../shared/errors/AppError";
import type { LLMAdapter } from "../../infrastructure/ai/adapter";
import { resolveAdapter } from "../../infrastructure/ai/resolve-adapter";
import type { CasClient } from "../../infrastructure/cas/casClient";
import { resolveCasClient } from "../../infrastructure/cas/resolveCasClient";
import { problemRepository } from "../../infrastructure/persistence/problemRepository";
import { inMemoryProblemStore } from "../../infrastructure/store/inMemoryProblemStore";
import { createDiagnosisPersistGate } from "../../shared/lib/diagnosis-persist";
import { getRequestUser } from "../../shared/lib/request-user";
import { creditCharging, type ChargeTicket } from "../billing/credits/creditCharging";

/** diagnose 라우터 주입 옵션(테스트·운영 공통). */
export interface DiagnosisRouteOptions {
  /** 기본값 `env.diagnosisPersistEnabled`(`DIAGNOSIS_PERSIST_ENABLED === "true"`). off면 저장소 호출 0. */
  diagnosisPersistEnabled?: boolean;
  /** 기본값 `env.diagnosisPersistUserIds`. 전체 플래그가 off여도 이 계정의 진단은 저장한다. */
  diagnosisPersistUserIds?: readonly string[];
}

/**
 * 성공한 진단을 `diagnoses`에 저장한다(MYPAGE-8). 응답과 크레딧 확정이 끝난 뒤 부르고, 어떤 실패도 삼킨다.
 * `ai_provider`/`ai_model`은 resume 저장(`persistVerifiedResume`)과 같은 환경변수 값을 쓴다.
 */
async function persistDiagnosis(problemId: string, workLines: readonly WorkLine[], diagnosis: DiagnoseResponseDto): Promise<void> {
  try {
    await problemRepository.saveDiagnosis({
      problemId,
      diagnosis: {
        // 진단에 실제로 쓴 줄(resume 저장의 workContext와 같은 정렬).
        lines: [...workLines].sort((a, b) => a.lineNo - b.lineNo).map((line) => ({ lineNo: line.lineNo, latex: line.latex })),
        lastValidLine: diagnosis.lastValidLine,
        stallLine: diagnosis.stallLine,
        errorTypeLabel: diagnosis.errorTypeLabel,
        errorDetail: diagnosis.errorDetail,
        relatedConcepts: diagnosis.relatedConcepts,
        reachedAnswerWithNotes: diagnosis.reachedAnswerWithNotes,
        isLowConfidence: diagnosis.isLowConfidence,
      },
      aiProvider: env.aiProvider ?? "openai",
      aiModel: env.aiModel,
    });
  } catch (error) {
    // 오류 문구에 학생 풀이가 섞일 수 있어 이름만 남긴다.
    console.error("[diagnosis.router] 진단 저장 실패", { name: error instanceof Error ? error.name : typeof error });
  }
}

interface ResolvedDiagnoseContext {
  problemText: string;
  grade: Grade;
}

/**
 * `problemId`로 저장소에서 문제 원문/학년을 조회한다. `chat.router.ts`의 `resolveChatContext`와
 * 동일한 소유권 검증 규칙(대상 없거나 다른 사용자 소유면 404)을 따른다.
 */
function resolveDiagnoseContext(problemId: string, userId: string): ResolvedDiagnoseContext {
  const stored = inMemoryProblemStore.get(problemId);

  if (!stored || stored.userId !== userId) {
    throw new AppError("validation_error", `문제(${problemId})를 찾을 수 없습니다.`, 404);
  }

  return { problemText: stored.problem.recognizedText, grade: stored.grade };
}

function createHandleDiagnose(adapter: LLMAdapter, casClient: CasClient, isPersistEnabledFor: (userId: string) => boolean) {
  return async function handleDiagnose(req: Request, res: Response, next: NextFunction): Promise<void> {
    const { problemId } = req.params as { problemId: string };
    const { workLines: requestWorkLines } = req.body as DiagnoseRequestDto;

    const userId = getRequestUser(req)?.id;
    if (!userId) {
      next(new AppError("unauthorized", "인증이 필요합니다.", 401));
      return;
    }

    let ticket: ChargeTicket | null = null;
    let completed: { workLines: WorkLine[]; diagnosis: DiagnoseResponseDto } | null = null;
    try {
      const { problemText, grade } = resolveDiagnoseContext(problemId, userId);

      // 선불 크레딧(C1): 문제를 확인한 뒤 예약 — 성공 응답 뒤 확정, 오류면 반환.
      const charge = await creditCharging.begin(req, { problemId, route: "diagnose" });
      if (!charge.ok) throw charge.error;
      ticket = charge.ticket;

      // 클라이언트가 확인/수정한 줄만 보내므로 진단 시점의 인식 메타데이터(`isLowConfidence`)는
      // 더 이상 유효하지 않다 — 확정된 값으로 간주해 false로 채운다.
      const workLines: WorkLine[] = requestWorkLines.map((line) => ({
        ...line,
        isLowConfidence: false,
      }));
      const casVerification = await casClient.verifyWorkLines(workLines);

      const diagnosis = await adapter.diagnose({ problem: problemText, workLines, casVerification, grade });
      inMemoryProblemStore.setDiagnosis(problemId, diagnosis);
      inMemoryProblemStore.setDiagnosedWorkLines(problemId, workLines);

      const responseBody = diagnoseResponseSchema.parse(diagnosis);
      res.status(200).json(responseBody);
      await ticket.commit();
      completed = { workLines, diagnosis: responseBody };
    } catch (error) {
      await ticket?.release("error");
      next(error);
    }

    // 응답 → 크레딧 확정 → 저장 순서. 저장이 느리거나 실패해도 앞의 둘에 영향이 없다.
    if (completed && isPersistEnabledFor(userId)) await persistDiagnosis(problemId, completed.workLines, completed.diagnosis);
  };
}

/**
 * `createChatRouter`와 동일한 이유로 adapter를 주입 가능하게 한다. `casClient`도 동일한
 * 이유(테스트 용이성 — 실제 `CAS_SERVICE_URL`/`fetch` 없이 결정적으로 검증)로 주입 가능하다.
 */
export function createDiagnosisRouter(
  adapter: LLMAdapter = resolveAdapter(),
  casClient: CasClient = resolveCasClient(),
  {
    diagnosisPersistEnabled = env.diagnosisPersistEnabled,
    diagnosisPersistUserIds = env.diagnosisPersistUserIds,
  }: DiagnosisRouteOptions = {},
): Router {
  const router = Router();
  const persistGate = createDiagnosisPersistGate(diagnosisPersistEnabled, diagnosisPersistUserIds);

  router.post(
    "/problems/:problemId/diagnose",
    authenticate,
    // 국외 이전 동의 게이트(P1b): 이용 권한·크레딧·SSE 헤더보다 앞.
    requireOverseasConsent,
    requireEntitlementPerProblem,
    rateLimiter,
    validateRequest(diagnoseRequestSchema),
    createHandleDiagnose(adapter, casClient, persistGate.isEnabledFor),
  );

  return router;
}
