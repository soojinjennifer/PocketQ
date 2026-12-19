import { Router, type NextFunction, type Request, type Response } from "express";
import { env } from "../../config/env";
import { createNcpMailClient } from "../../infrastructure/notify/ncp/ncpMailClient";
import { evaluateNcpMailerConfig } from "../../infrastructure/notify/ncp/ncpMailerConfig";
import {
  createLegalNoticeDeliveryRepository,
  createLegalNoticeMemberDirectory,
} from "../../infrastructure/persistence/legalNoticeDeliveryRepository";
import { createRequireCronSecret } from "../../middleware/require-ops-access";
import { createLegalNoticeJob, type LegalNoticeJob } from "./legalNoticeJob";

/**
 * 법정 고지 메일 내부 엔드포인트(CRON_SECRET 필요, 비면 503 — `/internal/billing/*`와 같은 보호).
 * - `POST /internal/legal-notice/tick`: 한 묶음 발송. 스케줄러(Render Cron 등)가 10분마다 부른다. `LEGAL_NOTICE_MAIL_ENABLED=true`가 아니면 보내지 않는다.
 * - `GET /internal/legal-notice/preview`: 보내지 않는다(dry run). 렌더한 제목·텍스트·HTML과 대상·발송 상태 수를 돌려준다. 수신 주소는 싣지 않는다.
 */
export interface LegalNoticeRouterDeps {
  job: LegalNoticeJob;
  cronSecret: string;
}

export function createDefaultLegalNoticeDeps(): LegalNoticeRouterDeps {
  const config = evaluateNcpMailerConfig({
    accessKey: env.ncpAccessKey,
    secretKey: env.ncpSecretKey,
    senderAddress: env.ncpMailSenderAddress,
    senderName: env.ncpMailSenderName,
    serviceId: env.ncpMailServiceId,
    apiBaseUrl: env.ncpMailApiBaseUrl,
    legacyApiUrl: env.ncpMailLegacyApiUrl,
  });
  return {
    cronSecret: env.cronSecret,
    job: createLegalNoticeJob({
      enabled: env.legalNoticeMailEnabled,
      mailer: config.ok ? createNcpMailClient({ config: config.config }) : null,
      webOrigin: env.billingWebOrigin,
      nodeEnv: env.nodeEnv,
      repository: createLegalNoticeDeliveryRepository(),
      directory: createLegalNoticeMemberDirectory(),
    }),
  };
}

function handle(work: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    work(req, res).catch(next);
  };
}

export function createLegalNoticeRouter(deps: LegalNoticeRouterDeps = createDefaultLegalNoticeDeps()): Router {
  const router = Router();
  const requireCronSecret = createRequireCronSecret(deps.cronSecret);

  router.post(
    "/internal/legal-notice/tick",
    requireCronSecret,
    handle(async (_req, res) => {
      res.status(200).json(await deps.job.tick());
    }),
  );

  router.get(
    "/internal/legal-notice/preview",
    requireCronSecret,
    handle(async (_req, res) => {
      res.status(200).json(await deps.job.preview());
    }),
  );

  return router;
}
