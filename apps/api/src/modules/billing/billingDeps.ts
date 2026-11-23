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
import { resolveGuardianNotifier, type GuardianNotifier } from "../../infrastructure/notify/guardianNotifier";
import { createLazyTossClientFactory, type TossClientFactory } from "../../infrastructure/payments/toss/resolveTossClient";
import { createAgeDeclarationService, type AgeDeclarationService } from "./ageDeclarationService";
import {
  createCheckoutAvailability,
  evaluateCheckoutConfig,
  type CheckoutAvailability,
  type CheckoutConfigResult,
} from "./checkoutAvailability";
import { createCheckoutService, type CheckoutService } from "./checkoutService";
import { entitlementService, type EntitlementService } from "./getEntitlement";
import { createGuardianConsentService, type GuardianConsentService } from "./guardianConsentService";

/** 결제 Phase 2 라우터가 쓰는 서비스 묶음. createApp이 기본값을 만들고 테스트는 fake로 바꿔 끼운다. */
export interface BillingPhase2Deps {
  availability: CheckoutAvailability;
  entitlement: EntitlementService;
  checkout: CheckoutService;
  ageDeclaration: AgeDeclarationService;
  guardian: GuardianConsentService;
}

export interface BillingPhase2Parts {
  config: CheckoutConfigResult;
  repo: BillingCheckoutRepository;
  guardianRepo: GuardianConsentRepository;
  notifier: GuardianNotifier;
  tossFactory: TossClientFactory;
  entitlement: EntitlementService;
  clock: () => Date;
  /** 2단계 설정 조회. 기본은 repo.getCheckoutSettings. */
  loadSettings?: () => ReturnType<BillingCheckoutRepository["getCheckoutSettings"]>;
  sleep?: (ms: number) => Promise<void>;
  confirmWaitMs?: number;
  confirmPollMs?: number;
}

export function createBillingPhase2Deps(parts: BillingPhase2Parts): BillingPhase2Deps {
  const { repo, guardianRepo, notifier, tossFactory, entitlement, clock } = parts;
  return {
    availability: createCheckoutAvailability({
      config: parts.config,
      loadSettings: parts.loadSettings ?? (() => repo.getCheckoutSettings()),
      clock,
    }),
    entitlement,
    checkout: createCheckoutService({
      repo,
      guardianRepo,
      entitlement,
      tossFactory,
      clock,
      ...(parts.sleep ? { sleep: parts.sleep } : {}),
      ...(parts.confirmWaitMs !== undefined ? { confirmWaitMs: parts.confirmWaitMs } : {}),
      ...(parts.confirmPollMs !== undefined ? { confirmPollMs: parts.confirmPollMs } : {}),
    }),
    ageDeclaration: createAgeDeclarationService({ repo, clock }),
    guardian: createGuardianConsentService({ repo, guardianRepo, notifier, clock }),
  };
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
  const repo = getDefaultBillingCheckoutRepository();
  return createBillingPhase2Deps({
    config,
    repo,
    guardianRepo: getDefaultGuardianConsentRepository(),
    notifier: resolveGuardianNotifier({ nodeEnv: env.nodeEnv, guardianNotifier: env.guardianNotifier }),
    tossFactory: createLazyTossClientFactory(),
    entitlement: entitlementService,
    clock: () => new Date(),
    loadSettings: () => (isBillingCheckoutDatabaseActive() ? repo.getCheckoutSettings() : Promise.resolve(null)),
  });
}
