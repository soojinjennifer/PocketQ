import cors from "cors";
import express, { type Express } from "express";
import { corsOptions } from "./config/cors";
import type { LLMAdapter } from "./infrastructure/ai/adapter";
import { resolveAdapter } from "./infrastructure/ai/resolve-adapter";
import type { CasClient } from "./infrastructure/cas/casClient";
import { resolveCasClient } from "./infrastructure/cas/resolveCasClient";
import { errorHandler } from "./middleware/error-handler";
import { createAccountRouter, type AccountRouterDeps } from "./modules/account/account.router";
import { env } from "./config/env";
import { createBillingRouter } from "./modules/billing/billing.router";
import { createDefaultBillingDeps, type BillingPhase2Deps } from "./modules/billing/billingDeps";
import { createCheckoutRouter } from "./modules/billing/checkout.router";
import { createGuardianConsentRouter } from "./modules/billing/guardianConsent.router";
import { createGuardianPublicRouter } from "./modules/billing/guardianPublic.router";
import { createAdminBillingRouter } from "./modules/billing/adminBilling.router";
import { createAppleNotificationRouter, createAppleRouter } from "./modules/billing/apple/apple.router";
import { createInternalBillingRouter } from "./modules/billing/internalBilling.router";
import { createSubscriptionRouter } from "./modules/billing/subscription.router";
import { createTossWebhookRouter } from "./modules/billing/tossWebhook.router";
import { createCreditCheckoutRouter, createCreditWebhookRouter } from "./modules/billing/credits/credits.router";
import { createChatRouter } from "./modules/chat/chat.router";
import { createConsentRouter, type ConsentDeps } from "./modules/consent/consent.router";
import { createLegalNoticeRouter, type LegalNoticeRouterDeps } from "./modules/legalNotice/legalNotice.router";
import { createDiagnosisRouter } from "./modules/diagnosis/diagnosis.router";
import { healthRouter } from "./modules/health/health.router";
import { createProblemsRouter } from "./modules/problems/problems.router";
import { createRecognitionRouter } from "./modules/recognition/recognition.router";
import { createResumeRouter } from "./modules/resume/resume.router";
import { createSolutionsRouter } from "./modules/solutions/solutions.router";
import { createSuggestionsRouter } from "./modules/suggestions/suggestions.router";
import { createWorkRouter } from "./modules/work/work.router";

/**
 * Express 앱 구성. 미들웨어·라우트 등록만 담당하고 서버 실행은 server.ts가 맡는다.
 *
 * `adapter`를 생략하면(운영 기본값) 여기서 `resolveAdapter()`를 단 한 번만 호출해
 * recognize/solve 라우트가 동일한 어댑터 인스턴스를 공유한다(예: OpenAI 클라이언트 중복 생성 방지).
 * `casClient`도 동일한 이유로 생략하면 `resolveCasClient()`를 한 번만 호출해 diagnose/resume
 * 라우트가 공유한다.
 * 테스트는 `createApp(new FakeLLMAdapter())`처럼 명시적으로 주입해 실제 `AI_PROVIDER`
 * 환경변수나 실제 API 호출과 무관하게 동작한다.
 *
 * `options.billing`(결제 Phase 2 서비스 묶음)을 생략하면 env로 기본 구성을 만든다 — 스위치가 닫혀 있으면(기본) 토스·DB를 부르지 않는다.
 * `options.trustProxyHops`를 생략하면 env `TRUST_PROXY_HOPS`(정수일 때만)를 쓴다(F8). 둘 다 없으면 trust proxy를 설정하지 않는다(기존 동작).
 */
export interface CreateAppOptions {
  billing?: BillingPhase2Deps;
  trustProxyHops?: number;
  /** 동의 이력 API(`/api/consents*`). 생략하면 Supabase 기본 구성. */
  consent?: ConsentDeps;
  /** 법정 고지 메일 내부 엔드포인트(`/internal/legal-notice/*`). 생략하면 env 기본 구성(발송 기본 off). */
  legalNotice?: LegalNoticeRouterDeps;
  /** 계정 관리(`/api/account/*`, 해외 서버 저장 동의 철회 포함). 생략하면 결제 저장소·Supabase 기본 구성. */
  account?: AccountRouterDeps;
}

export function createApp(
  adapter: LLMAdapter = resolveAdapter(),
  casClient: CasClient = resolveCasClient(),
  options: CreateAppOptions = {},
): Express {
  const app = express();
  const trustProxyHops = options.trustProxyHops ?? env.trustProxyHops;
  if (trustProxyHops !== undefined) app.set("trust proxy", trustProxyHops);
  const billing = options.billing ?? createDefaultBillingDeps();

  app.use(cors(corsOptions));
  // 결제 3A: Apple 알림 수신은 전역 express.json보다 앞 — 자체 파싱으로 본문 오류도 "실패"로 세고(실패만 제한) 400/413으로 답한다.
  app.use(createAppleNotificationRouter(billing));
  // 결제 3-2: 토스 웹훅도 전역 express.json보다 앞 — 서명을 원문 바이트로 검증한다(express.raw 64KB, 실패만 제한).
  app.use(createTossWebhookRouter(billing));
  // 선불 크레딧 C2 충전 결제 웹훅(일반결제 MID 전용 시크릿)도 같은 이유로 express.json 앞.
  app.use(createCreditWebhookRouter(billing.credits));
  app.use(express.json());

  app.use(healthRouter);
  app.use("/api", createRecognitionRouter(adapter));
  app.use("/api", createSolutionsRouter(adapter));
  app.use("/api", createChatRouter(adapter));
  app.use("/api", createSuggestionsRouter(adapter));
  app.use("/api", createProblemsRouter());
  app.use("/api", createAccountRouter(options.account));
  app.use("/api", createWorkRouter(adapter));
  app.use("/api", createDiagnosisRouter(adapter, casClient));
  app.use("/api", createResumeRouter(adapter, casClient));
  app.use("/api", createBillingRouter(billing.entitlement, billing.availability));
  app.use("/api", createCheckoutRouter(billing));
  app.use("/api", createGuardianConsentRouter(billing));
  app.use("/api", createGuardianPublicRouter(billing));
  app.use("/api", createSubscriptionRouter(billing));
  app.use("/api", createCreditCheckoutRouter(billing.credits));
  // 결제 Phase 3: 정기 작업(CRON_SECRET)·관리자 환불. /api 밖 경로(L1 §8).
  app.use(createInternalBillingRouter(billing));
  app.use(createAdminBillingRouter(billing));
  // 결제 3A: Apple 인앱결제(/api/billing/apple/*, 공개 알림 수신, 관리자 테스트 알림). 기본 닫힘(APPLE_IAP_SERVER_ENABLED).
  app.use(createAppleRouter(billing));
  // 정책 개편 2026-12: 동의 이력(POLICY §5)·법정 고지 메일(§9, CRON_SECRET).
  app.use("/api", createConsentRouter(options.consent));
  app.use(createLegalNoticeRouter(options.legalNotice));

  app.use(errorHandler);

  return app;
}
