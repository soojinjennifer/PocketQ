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
 * 결제가 열릴 수 있는 설정(env 쪽 통과)인데 `TRUST_PROXY_HOPS`가 없으면 기동 시 1회 경고한다(QA MEDIUM-2).
 * 프록시(Render) 뒤에서 미설정이면 req.ip가 프록시 IP라 동의 증빙 IP가 프록시 IP로 남고, 보호자 공개 링크 IP 제한(20회/10분)을
 * 모든 이용자가 함께 쓰게 된다. DB 열림 여부는 기동 시 알 수 없어 env 기준으로만 판단한다.
 */
let trustProxyWarned = false;
export function warnIfTrustProxyMissing(config: CheckoutConfigResult, trustProxyHops: number | undefined): boolean {
  if (!config.ok || trustProxyHops !== undefined || trustProxyWarned) return false;
  trustProxyWarned = true;
  console.warn(
    "[billing] 결제 설정이 켜져 있지만 TRUST_PROXY_HOPS가 없습니다 — 프록시 뒤라면 동의 IP가 프록시 IP로 기록되고 보호자 링크 IP 제한이 모든 이용자 공용이 됩니다(docs/DEPLOYMENT.md).",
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
