import type { CreditGuardianConsentCurrentResponse, GuardianConsentRequestResponse, ReconcileReportResponse } from "shared-types";
import type { AuthenticatedUser } from "../../shared/types/auth-user";
import { AppError } from "../../shared/errors/AppError";
import { env } from "../../config/env";
import {
  getDefaultBillingCheckoutRepository,
  isBillingCheckoutDatabaseActive,
  type BillingCheckoutRepository,
} from "../../infrastructure/persistence/billingCheckoutRepository";
import {
  getDefaultGuardianConsentRepository,
  type GuardianConsentRepository,
} from "../../infrastructure/persistence/guardianConsentRepository";
import { getDefaultBillingOpsRepository, type BillingOpsRepository } from "../../infrastructure/persistence/billingOpsRepository";
import { resolveGuardianNotifier, type GuardianNotifier } from "../../infrastructure/notify/guardianNotifier";
import { createLazyTossClientFactory, type TossClientFactory } from "../../infrastructure/payments/toss/resolveTossClient";
import { getDefaultAppleBillingRepository, type AppleBillingRepository } from "../../infrastructure/persistence/appleBillingRepository";
import { APPLE_CLOSED, evaluateAppleConfig, type AppleConfigResult } from "../../infrastructure/payments/apple/appleConfig";
import { loadAppleRootCertificates } from "../../infrastructure/payments/apple/appleRootCertificates";
import { createLazyAppleClientsFactory, type AppleClientsFactory } from "../../infrastructure/payments/apple/resolveAppleClients";
import { createAppleAdminService, type AppleAdminService } from "./apple/appleAdminService";
import { createAppleEligibilityService, type AppleEligibilityService } from "./apple/appleEligibilityService";
import { createAppleNotificationService, type AppleNotificationService } from "./apple/appleNotificationService";
import { createAppleReconcileService } from "./apple/appleReconcileService";
import { createAppleSync } from "./apple/appleSync";
import { createAppleTransactionService, type AppleTransactionService } from "./apple/appleTransactionService";
import { billingAlert, setBillingAlertClock } from "./opsAlert";
import { createBillingConsentRecorder } from "./billingConsentEvents";
import { createConsentRepository, type ConsentRepository } from "../../infrastructure/persistence/consentRepository";
import { createTossDailyReconcileService } from "./tossDailyReconcileService";
import { createTossWebhookService, type TossWebhookService, type TossWebhookSettings } from "./tossWebhookService";
import { createAgeDeclarationService, type AgeDeclarationService } from "./ageDeclarationService";
import { createBillingJobs, type BillingJobs } from "./billingJobs";
import { creditSweep as defaultCreditSweep } from "./credits/creditCharging";
import { creditOrderRepository, type CreditOrderRepository } from "../../infrastructure/persistence/creditOrderRepository";
import { creditRepository, type CreditRepository } from "../../infrastructure/persistence/creditRepository";
import { createLazyTossPaymentClientFactory, type TossPaymentClientFactory } from "../../infrastructure/payments/toss/tossPaymentClient";
import { createCreditAdminService, type CreditAdminService } from "./credits/creditAdminService";
import { createCreditAutoRemainder } from "./credits/creditAutoRemainder";
import { createCreditCheckoutService, createCreditGate, creditsDisabledError, type CreditCheckoutService, type CreditGateService, type OpenCreditGate } from "./credits/creditCheckoutService";
import { createCreditGuardianConsents } from "./credits/creditGuardianConsents";
import { createCreditOpsService } from "./credits/creditOpsService";
import { createCreditHistoryService, type CreditHistoryService } from "./credits/creditHistory";
import { CREDIT_PAYMENT_CLOSED, creditPaymentConfigFromEnv, type CreditPaymentConfigResult } from "./credits/creditPaymentConfig";
import { createCreditSettlement } from "./credits/creditSettlement";
import { createCreditWebhookService, type CreditWebhookService, type CreditWebhookSettings } from "./credits/creditWebhookService";
import { createCardChangeService, type CardChangeService } from "./cardChangeService";
import { createExpiryService } from "./expiryService";
import { createPaymentHistoryService, type PaymentHistoryService } from "./paymentHistoryService";
import { createPaymentSettlement } from "./paymentSettlement";
import { createReconcileService } from "./reconcileService";
import { createRefundService, type RefundService } from "./refundService";
import { basicRefundRepository, type BasicRefundRepository } from "../../infrastructure/persistence/basicRefundRepository";
import { createBasicRefundService, type BasicRefundService } from "./basicRefundService";
import { createRenewalService, type RenewalService } from "./renewalService";
import { createSubscriptionManagementService, type SubscriptionManagementService } from "./subscriptionManagementService";
import {
  createCheckoutAvailability,
  evaluateCheckoutConfig,
  type CheckoutAvailability,
  type CheckoutConfigResult,
} from "./checkoutAvailability";
import { createCheckoutService, type CheckoutService } from "./checkoutService";
import { entitlementService, type EntitlementService } from "./getEntitlement";
import { createGuardianConsentService, type GuardianConsentService, type GuardianRequestInput } from "./guardianConsentService";
import { createGuardianLinkGate, creditGuardianGate, type GuardianLinkGate } from "./guardianLinkGate";
import { parseEncryptionKey } from "./secretBox";
import { CLOSED_MINOR_PAYMENT_POLICY, createMinorPaymentPolicies, type MinorPaymentPolicy } from "./minorPaymentPolicy";
import {
  createIdentityVerificationService,
  DISABLED_IDENTITY_VERIFICATION,
  type IdentityVerificationService,
} from "../../infrastructure/identity/identityVerificationService";

/** 결제 Phase 3 관리자·내부 작업 인증 설정. 값이 비면 닫힘(계획 §7.3). */
export interface BillingOpsAccess {
  cronSecret: string;
  adminToken: string;
  adminUserIds: readonly string[];
}

/** 결제 3A Apple 서비스 묶음. 설정이 닫혀 있으면 모든 서비스가 403(사용자)·503(알림)을 준다. */
export interface AppleBillingDeps {
  config: AppleConfigResult;
  eligibility: AppleEligibilityService;
  transactions: AppleTransactionService;
  notifications: AppleNotificationService;
  admin: AppleAdminService;
}

/** 결제 3A 조립 재료. */
export interface AppleBillingParts {
  config: AppleConfigResult;
  repo: AppleBillingRepository;
  clientsFactory: AppleClientsFactory;
  /** 결제내역에 Apple 거래를 섞을지(기본 true). 운영 기본은 DB 활성화 전에는 Supabase를 부르지 않는다. */
  history?: Pick<AppleBillingRepository, "listAppleTransactions"> | null;
  processBudgetMs?: number;
  nowMs?: () => number;
}

/** 결제 Phase 2·3 라우터가 쓰는 서비스 묶음. createApp이 기본값을 만들고 테스트는 fake로 바꿔 끼운다. */
export interface BillingPhase2Deps {
  availability: CheckoutAvailability;
  entitlement: EntitlementService;
  checkout: CheckoutService;
  ageDeclaration: AgeDeclarationService;
  guardian: GuardianConsentService;
  /** 보호자 공개 링크의 열림 판정(구독·충전 동의마다 게이트가 다르다). */
  guardianLinkGate: GuardianLinkGate;
  /** 3단계: 구독 관리·해지·해지 취소. */
  management: SubscriptionManagementService;
  cardChange: CardChangeService;
  history: PaymentHistoryService;
  jobs: BillingJobs;
  refund: RefundService;
  /** 정책 2026-12 P1: Basic 즉시 중도해지·환불(견적·신청). 플래그가 꺼져 있으면 404. */
  basicRefund: BasicRefundService;
  access: BillingOpsAccess;
  /** 3A Apple 인앱결제. */
  apple: AppleBillingDeps;
  /** 3-2 토스 웹훅(BILLING_DELETED). TOSS_WEBHOOK_SECRET이 비면 enabled=false(503). */
  tossWebhook: TossWebhookService;
  /** 3-2 갱신 미리보기(`/internal/billing/renewal-preview`)·결제일 지연 알림. */
  renewal: RenewalService;
  /** 3-2 일일 대조 보고서 요약(`/internal/billing/reconcile-report`). date(KST "YYYY-MM-DD")가 없으면 최근 7일. */
  reconcileReports(date: string | null): Promise<ReconcileReportResponse>;
  /** 선불 크레딧 C2: 충전 결제·관리자 조정/환불·충전 웹훅. 기본 닫힘(credits_enabled·약관·환불 요약·일반결제 키). */
  credits: BillingCreditDeps;
}

export interface BillingCreditDeps {
  gate: CreditGateService;
  /** 충전 화면의 나이 신고(구독 판매가 닫혀 있어도 충전이 열려 있으면 받는다). 구독과 같은 서비스를 쓴다. */
  ageDeclaration: AgeDeclarationService;
  checkout: CreditCheckoutService;
  /** 만 19세 미만 충전 1건의 보호자 동의(학생 쪽). */
  guardian: CreditGuardianService;
  admin: CreditAdminService;
  webhook: CreditWebhookService;
  /** 크레딧 사용 내역(원장). */
  history: CreditHistoryService;
}

export interface CreditGuardianService {
  request(user: AuthenticatedUser, gate: OpenCreditGate, packId: string, input: GuardianRequestInput): Promise<{ created: boolean; body: GuardianConsentRequestResponse }>;
  current(user: AuthenticatedUser, gate: OpenCreditGate): Promise<CreditGuardianConsentCurrentResponse>;
}

/** 선불 크레딧 C2 구성. 생략하면 일반결제 키 없음(충전 결제 닫힘, tick 단계 없음, 웹훅 503). */
export interface BillingCreditParts {
  paymentConfig: CreditPaymentConfigResult;
  /** 보호자 연락처 암호화 키(`BILLING_ENCRYPTION_KEY`). 구독 결제 스위치와 무관하게 읽는다. 없으면 충전 보호자 동의는 닫힘. */
  encryptionKey?: Buffer | null;
  credits?: CreditRepository;
  orders?: CreditOrderRepository;
  paymentFactory?: TossPaymentClientFactory;
  webhook?: CreditWebhookSettings;
  /** 토스 가맹 심사 계정(테스트 키일 때만 충전을 연다). */
  reviewUserIds?: readonly string[];
}

export interface BillingPhase2Parts {
  config: CheckoutConfigResult;
  repo: BillingCheckoutRepository;
  ops: BillingOpsRepository;
  guardianRepo: GuardianConsentRepository;
  notifier: GuardianNotifier;
  /** env BILLING_RENEWALS_ENABLED. 기본 false. */
  renewalsEnabled?: boolean;
  access?: BillingOpsAccess;
  tossFactory: TossClientFactory;
  entitlement: EntitlementService;
  clock: () => Date;
  /** 2단계 설정 조회. 기본은 repo.getCheckoutSettings. */
  loadSettings?: () => ReturnType<BillingCheckoutRepository["getCheckoutSettings"]>;
  sleep?: (ms: number) => Promise<void>;
  confirmWaitMs?: number;
  confirmPollMs?: number;
  /** 3A Apple. 생략하면 닫힘(env 기본값과 같다). */
  apple?: AppleBillingParts;
  /** 3-2 토스 웹훅 서명 설정. 생략하면 닫힘(secret ""). */
  tossWebhook?: TossWebhookSettings;
  /** 3-2 일일 대조 개별 조회 간격 대기(테스트 주입). */
  reconcileSleep?: (ms: number) => Promise<void>;
  /** 3-2 웹훅 서명 시각 비교·일일 대조 예산 측정(테스트 주입). 기본 Date.now. */
  nowMs?: () => number;
  /** 선불 크레딧 C1 예약 반환 단계. 생략하면 기본 저장소(DB 활성화 전에는 0건, Supabase 호출 없음). */
  creditSweep?: { sweep(): Promise<number> };
  /** env USER_IMMEDIATE_REFUND_ENABLED(정책 2026-12 P1). 기본 false. */
  immediateRefundEnabled?: boolean;
  /** 즉시 중도해지 저장소. 생략하면 기본(Supabase) 저장소. */
  basicRefundRepo?: BasicRefundRepository;
  /** 정책 2026-12 P1b: 결제·Apple·보호자 동의의 `consent_events` 기록 저장소. 생략하면 기록하지 않는다(운영 기본 구성은 Supabase). */
  consentRepo?: Pick<ConsentRepository, "insertEvents">;
  /**
   * 만 19세 미만 Basic(토스) 결제 열림 정책(약관 v1.2 제6조의8 제2항, 2026-12-20·12-24). 생략하면 닫힘 — 운영 기본 구성은
   * `createMinorPaymentPolicies(본인확인, MINOR_BASIC_PURCHASE_ENABLED).basic`을 넘긴다.
   */
  minorPayment?: MinorPaymentPolicy;
  /** 만 19세 미만 Apple 구매 자격 정책. 생략하면 닫힘(운영은 항상 닫힘, 2026-12-24 D6). */
  minorApplePayment?: MinorPaymentPolicy;
  /** 만 19세 미만 선불 충전 정책. 생략하면 닫힘(운영은 env MINOR_CREDIT_PURCHASE_ENABLED, L1 §6B.8). */
  minorCreditPayment?: MinorPaymentPolicy;
  /** 보호자 본인확인(포트원). 생략하면 닫힘. */
  identity?: IdentityVerificationService;
  /** 선불 크레딧 C2. 생략하면 닫힘. */
  credits?: BillingCreditParts;
}

export function createBillingPhase2Deps(parts: BillingPhase2Parts): BillingPhase2Deps {
  const { repo, ops, guardianRepo, notifier, tossFactory, entitlement, clock, config } = parts;
  // 알림 억제·집계 시계를 앱 시계에 맞춘다(3-2 §5).
  setBillingAlertClock(() => clock().getTime());
  const consentEvents = createBillingConsentRecorder(parts.consentRepo, clock);
  const minorPayment = parts.minorPayment ?? CLOSED_MINOR_PAYMENT_POLICY;
  const minorApplePayment = parts.minorApplePayment ?? CLOSED_MINOR_PAYMENT_POLICY;
  const minorCreditPayment = parts.minorCreditPayment ?? CLOSED_MINOR_PAYMENT_POLICY;
  const identity = parts.identity ?? DISABLED_IDENTITY_VERIFICATION;
  const loadSettings = parts.loadSettings ?? (() => repo.getCheckoutSettings());
  const availability = createCheckoutAvailability({
    config,
    loadSettings,
    clock,
  });
  const settlement = createPaymentSettlement({ repo, ops, clock });
  const expiry = createExpiryService({ ops, clock });
  const appleParts: AppleBillingParts = parts.apple ?? {
    config: APPLE_CLOSED,
    repo: getDefaultAppleBillingRepository(),
    clientsFactory: createLazyAppleClientsFactory(),
    history: null,
  };
  const history = createPaymentHistoryService({ ops, apple: appleParts.history === undefined ? appleParts.repo : appleParts.history });
  const appleSync = createAppleSync({ clientsFactory: appleParts.clientsFactory, appleRepo: appleParts.repo, repo, guardianRepo, clock });
  const appleNotifications = createAppleNotificationService({
    config: appleParts.config,
    clientsFactory: appleParts.clientsFactory,
    appleRepo: appleParts.repo,
    repo,
    guardianRepo,
    sync: appleSync,
    clock,
    ...(appleParts.processBudgetMs !== undefined ? { processBudgetMs: appleParts.processBudgetMs } : {}),
  });
  const appleReconcile = createAppleReconcileService({
    config: appleParts.config,
    clientsFactory: appleParts.clientsFactory,
    appleRepo: appleParts.repo,
    ops,
    notifications: appleNotifications,
    sync: appleSync,
    clock,
    holder: () => crypto.randomUUID(),
    ...(appleParts.nowMs ? { nowMs: appleParts.nowMs } : {}),
  });
  const apple: AppleBillingDeps = {
    config: appleParts.config,
    eligibility: createAppleEligibilityService({ config: appleParts.config, appleRepo: appleParts.repo, repo, guardianRepo, expiry, loadSettings, clock, consentEvents, minorPayment: minorApplePayment }),
    transactions: createAppleTransactionService({
      config: appleParts.config,
      clientsFactory: appleParts.clientsFactory,
      appleRepo: appleParts.repo,
      repo,
      entitlement,
      sync: appleSync,
    }),
    notifications: appleNotifications,
    admin: createAppleAdminService({ config: appleParts.config, clientsFactory: appleParts.clientsFactory }),
  };
  const renewal = createRenewalService({ repo, ops, settlement, tossFactory, config, envEnabled: parts.renewalsEnabled === true, clock });
  const refund = createRefundService({ ops, tossFactory, config, clock });
  const immediateRefundEnabled = parts.immediateRefundEnabled === true;
  const basicRefund = createBasicRefundService({
    enabled: immediateRefundEnabled,
    repo: parts.basicRefundRepo ?? basicRefundRepository,
    checkoutRepo: repo,
    ops,
    refund,
    expiry,
    clock,
  });
  const reconcile = createReconcileService({ repo, ops, settlement, refund, tossFactory, config, clock });
  const tossWebhook = createTossWebhookService({
    ops,
    config,
    settings: parts.tossWebhook ?? { secret: "" },
    clock,
    ...(parts.nowMs ? { nowMs: parts.nowMs } : {}),
  });
  const tossDaily = createTossDailyReconcileService({
    ops,
    settlement,
    tossFactory,
    config,
    clock,
    holder: () => crypto.randomUUID(),
    ...(parts.nowMs ? { nowMs: parts.nowMs } : {}),
    ...(parts.reconcileSleep ? { sleep: parts.reconcileSleep } : {}),
  });
  const creditParts: BillingCreditParts = parts.credits ?? { paymentConfig: CREDIT_PAYMENT_CLOSED };
  const creditRepo = creditParts.credits ?? creditRepository;
  const creditOrders = creditParts.orders ?? creditOrderRepository;
  const paymentFactory = creditParts.paymentFactory ?? createLazyTossPaymentClientFactory();
  const creditMode = creditParts.paymentConfig.ok ? creditParts.paymentConfig.config.mode : null;
  const creditAutoRemainder = createCreditAutoRemainder({ orders: creditOrders, mode: creditMode });
  const creditSettlement = createCreditSettlement({ orders: creditOrders, clock, mode: creditMode, autoRemainder: creditAutoRemainder });
  const creditAdmin = createCreditAdminService({ credits: creditRepo, orders: creditOrders, paymentConfig: creditParts.paymentConfig, paymentFactory, clock, autoRemainder: creditAutoRemainder });
  const ageDeclaration = createAgeDeclarationService({ repo, clock });
  const creditGate = createCreditGate({ paymentConfig: creditParts.paymentConfig, credits: creditRepo, orders: creditOrders, loadCheckoutSettings: loadSettings, clock, reviewUserIds: creditParts.reviewUserIds ?? [] });
  const creditEncryptionKey = creditParts.paymentConfig.ok ? (creditParts.encryptionKey ?? null) : null;
  const creditConsents = createCreditGuardianConsents({ guardianRepo, clock });
  const guardian = createGuardianConsentService({ repo, guardianRepo, notifier, clock, consentEvents, minorPayment, minorCreditPayment, creditConsents, identity });
  const creditGuardian: CreditGuardianService = {
    async request(user, gate, packId, input) {
      if (!creditEncryptionKey) throw creditsDisabledError();
      const pack = (await creditRepo.listActivePacks()).find((candidate) => candidate.id === packId);
      if (!pack) throw new AppError("credit_pack_not_found", "충전권을 찾지 못했어요.", 404);
      const { creditsPerProblem, wonPerCredit } = gate.settings;
      return guardian.requestCredit(
        user,
        creditGuardianGate(gate, creditEncryptionKey),
        { pack, creditsPerProblem, wonPerCredit, pricingVersion: gate.pricingVersion },
        input,
      );
    },
    async current(user, gate) {
      return creditConsents.current(user.id, await creditRepo.listActivePacks(), gate.pricingVersion);
    },
  };
  const credits: BillingCreditDeps = {
    guardian: creditGuardian,
    ageDeclaration,
    history: createCreditHistoryService(creditRepo),
    gate: creditGate,
    checkout: createCreditCheckoutService({
      credits: creditRepo,
      orders: creditOrders,
      profiles: repo,
      entitlement,
      paymentFactory,
      settlement: creditSettlement,
      minorPayment: minorCreditPayment,
      guardianConsents: creditConsents,
      consentEvents,
      clock,
      ...(parts.sleep ? { sleep: parts.sleep } : {}),
      ...(parts.confirmWaitMs !== undefined ? { confirmWaitMs: parts.confirmWaitMs } : {}),
      ...(parts.confirmPollMs !== undefined ? { confirmPollMs: parts.confirmPollMs } : {}),
    }),
    admin: creditAdmin,
    webhook: createCreditWebhookService({
      ops,
      orders: creditOrders,
      settlement: creditSettlement,
      paymentConfig: creditParts.paymentConfig,
      paymentFactory,
      settings: creditParts.webhook ?? { secret: "" },
      clock,
      ...(parts.nowMs ? { nowMs: parts.nowMs } : {}),
    }),
  };
  const creditOps = creditParts.paymentConfig.ok
    ? createCreditOpsService({
        orders: creditOrders,
        ops,
        settlement: creditSettlement,
        admin: creditAdmin,
        paymentConfig: creditParts.paymentConfig,
        paymentFactory,
        clock,
        holder: () => crypto.randomUUID(),
        ...(parts.nowMs ? { nowMs: parts.nowMs } : {}),
      })
    : null;
  const kstDay = (date: Date) => new Date(date.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return {
    credits,
    availability,
    entitlement,
    management: createSubscriptionManagementService({ repo, ops, guardianRepo, history, expiry, renewal, availability, config, clock, immediateRefundEnabled, minorPayment }),
    cardChange: createCardChangeService({ repo, ops, expiry, tossFactory, config, clock, ...(parts.sleep ? { sleep: parts.sleep } : {}) }),
    history,
    jobs: createBillingJobs({
      ops,
      reconcile,
      expiry,
      renewal,
      apple: appleReconcile,
      tossDaily,
      tossWebhook,
      creditSweep: parts.creditSweep ?? defaultCreditSweep,
      guardianPurge: guardianRepo,
      ...(creditOps ? { creditOrders: creditOps } : {}),
      clock,
    }),
    tossWebhook,
    renewal,
    async reconcileReports(date) {
      const today = kstDay(clock());
      const from = date ?? kstDay(new Date(clock().getTime() - 6 * 24 * 60 * 60 * 1000));
      const rows = await ops.listReconcileReports(from, date ?? today);
      return {
        reports: rows.map((row) => ({
          runDate: row.runDate,
          windowStart: row.windowStart ? row.windowStart.toISOString() : null,
          windowEnd: row.windowEnd ? row.windowEnd.toISOString() : null,
          tossTransactions: row.tossTransactions,
          ordersCompared: row.ordersCompared,
          mismatches: row.mismatches,
          autoFixed: row.autoFixed,
          partial: row.partial,
          runs: row.runs,
          details: row.details,
          updatedAt: row.updatedAt ? row.updatedAt.toISOString() : null,
        })),
      };
    },
    refund,
    basicRefund,
    access: parts.access ?? { cronSecret: "", adminToken: "", adminUserIds: [] },
    apple,
    checkout: createCheckoutService({
      repo,
      consentEvents,
      ops,
      beforeUserAction: (userId) => expiry.expireForUser(userId),
      guardianRepo,
      entitlement,
      tossFactory,
      clock,
      minorPayment,
      ...(parts.sleep ? { sleep: parts.sleep } : {}),
      ...(parts.confirmWaitMs !== undefined ? { confirmWaitMs: parts.confirmWaitMs } : {}),
      ...(parts.confirmPollMs !== undefined ? { confirmPollMs: parts.confirmPollMs } : {}),
    }),
    ageDeclaration,
    guardian,
    guardianLinkGate: createGuardianLinkGate({ availability, creditGate, creditEncryptionKey, guardianRepo }),
  };
}

/**
 * 결제가 열릴 수 있는 설정(env 쪽 통과)인데 `TRUST_PROXY_HOPS`가 없으면 기동 시 1회 경고한다(QA MEDIUM-2).
 * 프록시(Render) 뒤에서 미설정이면 req.ip가 프록시 IP라 보호자 공개 링크 IP 제한(20회/10분)을 모든 이용자가 함께 쓰게 된다
 * (동의 증빙 IP는 정책 2026-12 P1b부터 저장하지 않는다). DB 열림 여부는 기동 시 알 수 없어 env 기준으로만 판단한다.
 */
let trustProxyWarned = false;
export function warnIfTrustProxyMissing(config: CheckoutConfigResult, trustProxyHops: number | undefined): boolean {
  if (!config.ok || trustProxyHops !== undefined || trustProxyWarned) return false;
  trustProxyWarned = true;
  console.warn(
    "[billing] 결제 설정이 켜져 있지만 TRUST_PROXY_HOPS가 없습니다 — 프록시 뒤라면 보호자 링크 IP 제한이 모든 이용자 공용이 됩니다(docs/DEPLOYMENT.md).",
  );
  return true;
}

/**
 * 운영 기본 구성(env). 스위치가 닫혀 있으면 DB도 토스도 건드리지 않는다. `BILLING_CHECKOUT_ENABLED=true`인데 키 등이 틀리면
 * 닫힘 이유 코드만 경고로 남긴다(키 값은 남기지 않는다). DB 설정은 server.ts가 `activateBillingCheckoutDatabase()`를 부른 뒤에만 읽는다.
 */
export function createDefaultBillingDeps(): BillingPhase2Deps {
  const config = evaluateCheckoutConfig({
    enabled: env.billingCheckoutEnabled,
    secretKey: env.tossSecretKey,
    clientKey: env.tossClientKey,
    liveKeysAllowed: env.tossLiveKeysAllowed,
    encryptionKey: env.billingEncryptionKey,
    webOrigin: env.billingWebOrigin,
    nodeEnv: env.nodeEnv,
  });
  if (!config.ok && config.reason !== "switch_off") {
    console.warn(`[billing] 결제 스위치는 켜졌지만 설정이 올바르지 않아 결제를 닫습니다(이유: ${config.reason}).`);
  }
  warnIfTrustProxyMissing(config, env.trustProxyHops);
  const repo = getDefaultBillingCheckoutRepository();
  const appleConfig = evaluateAppleConfig(
    {
      enabled: env.appleIapServerEnabled,
      bundleId: env.appleBundleId,
      appAppleId: env.appleAppAppleId,
      keyId: env.appleIapKeyId,
      issuerId: env.appleIapIssuerId,
      privateKeyBase64: env.appleIapPrivateKeyBase64,
      acceptedEnvironments: env.appleAcceptedEnvironments,
      sandboxAllowedUserIds: env.appleSandboxAllowedUserIds,
      onlineChecks: env.appleOnlineChecks,
    },
    () => (env.appleRootCertDir ? loadAppleRootCertificates(env.appleRootCertDir) : loadAppleRootCertificates()),
  );
  if (!appleConfig.ok && appleConfig.reason !== "switch_off") {
    billingAlert("apple_config_invalid", { code: appleConfig.reason });
    console.warn(`[billing] Apple 스위치는 켜졌지만 설정이 올바르지 않아 Apple 기능을 닫습니다(이유: ${appleConfig.reason}).`);
  }
  const appleRepo = getDefaultAppleBillingRepository();
  // 선불 크레딧 C2 일반결제 키. 비어 있으면(기본) 조용히 닫힘, 값이 있는데 틀리면 이유 코드만 경고(키 값 없음).
  const creditPaymentConfig = creditPaymentConfigFromEnv();
  // 약관 v1.2 제6조의8 제2항: 미성년 결제는 본인확인 + 범위별 env(Basic MINOR_BASIC_PURCHASE_ENABLED, 충전 MINOR_CREDIT_PURCHASE_ENABLED)일 때만.
  // Apple 구매는 닫힘(2026-12-24 D6).
  const identity = createIdentityVerificationService();
  const creditEncryptionKey = parseEncryptionKey(env.billingEncryptionKey);
  if (env.minorCreditPurchaseEnabled && (!identity.available || !creditEncryptionKey)) {
    console.warn(
      `[billing] MINOR_CREDIT_PURCHASE_ENABLED=true이지만 ${!identity.available ? "본인확인" : "BILLING_ENCRYPTION_KEY"} 설정이 없어 만 19세 미만 충전을 닫습니다.`,
    );
  }
  const minorPolicies = createMinorPaymentPolicies(identity, {
    basic: env.minorBasicPurchaseEnabled,
    credits: env.minorCreditPurchaseEnabled && creditEncryptionKey !== null,
  });
  if (!creditPaymentConfig.ok && creditPaymentConfig.reason !== "payment_keys_missing") {
    console.warn(`[billing] 크레딧 충전 일반결제 설정이 올바르지 않아 충전 결제를 닫습니다(이유: ${creditPaymentConfig.reason}).`);
  }
  return createBillingPhase2Deps({
    credits: { paymentConfig: creditPaymentConfig, encryptionKey: creditEncryptionKey, reviewUserIds: env.creditsReviewUserIds, webhook: { secret: env.tossPaymentWebhookSecret, keyFormat: env.tossWebhookKeyFormat } },
    config,
    repo,
    ops: getDefaultBillingOpsRepository(),
    renewalsEnabled: env.billingRenewalsEnabled,
    immediateRefundEnabled: env.userImmediateRefundEnabled,
    access: { cronSecret: env.cronSecret, adminToken: env.billingAdminToken, adminUserIds: env.billingAdminUserIds },
    tossWebhook: { secret: env.tossWebhookSecret, keyFormat: env.tossWebhookKeyFormat },
    guardianRepo: getDefaultGuardianConsentRepository(),
    notifier: resolveGuardianNotifier(
      {
        nodeEnv: env.nodeEnv,
        guardianNotifier: env.guardianNotifier,
        ncp: {
          accessKey: env.ncpAccessKey,
          secretKey: env.ncpSecretKey,
          senderAddress: env.ncpMailSenderAddress,
          senderName: env.ncpMailSenderName,
          serviceId: env.ncpMailServiceId,
          apiBaseUrl: env.ncpMailApiBaseUrl,
          legacyApiUrl: env.ncpMailLegacyApiUrl,
        },
      },
      // 설정 오류는 이유 코드만 운영 알림으로 남긴다(키 값 없음). 이 상태면 보호자 동의 요청은 503이다.
      { onConfigInvalid: (reason) => billingAlert("guardian_notifier_config_invalid", { code: reason }) },
    ),
    tossFactory: createLazyTossClientFactory(),
    entitlement: entitlementService,
    consentRepo: createConsentRepository(),
    minorPayment: minorPolicies.basic,
    minorApplePayment: minorPolicies.apple,
    minorCreditPayment: minorPolicies.credits,
    identity,
    clock: () => new Date(),
    loadSettings: () => (isBillingCheckoutDatabaseActive() ? repo.getCheckoutSettings() : Promise.resolve(null)),
    apple: {
      config: appleConfig,
      repo: appleRepo,
      clientsFactory: createLazyAppleClientsFactory(),
      // DB 활성화(server.ts) 전에는 Apple 거래 조회도 하지 않는다(createApp만 쓰는 테스트·스크립트).
      history: { listAppleTransactions: (...args) => (isBillingCheckoutDatabaseActive() ? appleRepo.listAppleTransactions(...args) : Promise.resolve([])) },
    },
  });
}
