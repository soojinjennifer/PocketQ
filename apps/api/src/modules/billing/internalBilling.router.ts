import { Router } from "express";
import { createRequireCronSecret } from "../../middleware/require-ops-access";
import type { BillingPhase2Deps } from "./billingDeps";
import type { JobScope } from "./billingJobs";
import { asyncHandler } from "./routeHelpers";

/**
 * 정기 작업 엔드포인트(계획 §2.4·§3.5, DQ-2). 스케줄러(Render Cron Job 10분마다 + pg_cron 보조)가 `Authorization: Bearer ${CRON_SECRET}`로 부른다.
 * - tick: lease → 대사 → 만료 스윕 → 갱신. 갱신은 BILLING_RENEWALS_ENABLED·DB 스위치가 모두 열려야 청구한다(기본 닫힘).
 * - run-renewals·reconcile: L1 §8 경로 유지(tick의 부분 실행). 같은 lease를 쓰므로 tick과 겹치지 않는다.
 * CRON_SECRET이 비면 503. requireEntitlement·사용자 인증은 붙이지 않는다. 시크릿을 **먼저** 확인하고, rate limit은 인증 실패에만
 * 건다(IP별 분당 30회 초과 → 429). 올바른 시크릿의 호출은 틀린 호출 때문에 막히지 않는다(QA MEDIUM-2).
 */
export function createInternalBillingRouter(deps: BillingPhase2Deps): Router {
  const router = Router();
  const requireCronSecret = createRequireCronSecret(deps.access.cronSecret);

  const paths: Record<string, JobScope> = {
    "/internal/billing/tick": "all",
    "/internal/billing/run-renewals": "renewals",
    "/internal/billing/reconcile": "reconcile",
    // 3A: Apple 알림 재처리 + 일 1회 Apple 대사만(tick의 Apple 단계).
    "/internal/billing/apple/reconcile": "apple",
  };
  for (const [path, scope] of Object.entries(paths)) {
    router.post(
      path,
      requireCronSecret,
      asyncHandler(async (_req, res) => {
        res.status(200).json(await deps.jobs.run(scope));
      }),
    );
  }
  return router;
}
