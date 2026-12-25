/**
 * 결제 Phase 2 API 통합 테스트 하네스: 실제 createApp + 실제 라우터, 메모리 저장소, 가짜 토스, 기록용 발송기, 고정 시계.
 * 실제 토스·Supabase·메일을 부르지 않는다. 인증(`authenticate`)은 각 테스트 파일이 `@supabase/supabase-js`를 vi.mock한다.
 */
import type { Express } from "express";
import { createApp } from "../app";
import { FakeLLMAdapter } from "../infrastructure/ai/fake-adapter";
import type { ConsentRequestMessage, DecisionReceiptMessage, GuardianNotifier } from "../infrastructure/notify/guardianNotifier";
import { createFakeTossClient, type FakeToss } from "../infrastructure/payments/toss/fakeTossClient";
import type { TossClientFactory } from "../infrastructure/payments/toss/resolveTossClient";
import { createBillingPhase2Deps, type BillingPhase2Deps } from "../modules/billing/billingDeps";
import { evaluateCheckoutConfig, type CheckoutConfigResult, type CheckoutSettings } from "../modules/billing/checkoutAvailability";
import { createEntitlementService } from "../modules/billing/getEntitlement";
import { fixedMinorPaymentPolicy, type MinorPaymentPolicy } from "../modules/billing/minorPaymentPolicy";
import { generateKeyPairSync } from "node:crypto";
import { APPLE_CLOSED, evaluateAppleConfig, type AppleConfigResult } from "../infrastructure/payments/apple/appleConfig";
import { createLibraryVerifier } from "../infrastructure/payments/apple/appleLibraryAdapter";
import { createLazyAppleClientsFactory } from "../infrastructure/payments/apple/resolveAppleClients";
import { TEST_APP_APPLE_ID, TEST_BUNDLE_ID, TEST_PRODUCT_ID, TEST_ROOT_DER } from "./apple/appleJwsFixtures";
import { createFakeAppleWorld, type FakeAppleWorld } from "./apple/fakeAppleWorld";
import { kst, PAID_SETTINGS } from "./billingFixtures";
import { createInMemoryBillingStore, type InMemoryBillingStore } from "./inMemoryBillingStore";
import { FakeConsentRepository } from "./fakeConsentRepository";
import { FakeCreditStore } from "./fakeCreditStore";
import { FakeTossPaymentClient } from "./fakeTossPaymentClient";
import { FakeIdentityVerifier } from "./fakeIdentityVerifier";
import { createIdentityVerificationService, type IdentityVerificationService } from "../infrastructure/identity/identityVerificationService";

/** 테스트 포트원 공개값(실제 값 아님). */
export const TEST_PORTONE_STORE_ID = "store-00000000-0000-4000-8000-000000000000";
export const TEST_PORTONE_CHANNEL_KEY = "channel-key-00000000-0000-4000-8000-000000000000";
import { evaluateCreditPaymentConfig, type CreditPaymentConfigResult } from "../modules/billing/credits/creditPaymentConfig";

export const TEST_SECRET_KEY = "test_sk_FAKESECRETvalue0000000001";
export const TEST_CLIENT_KEY = "test_ck_FAKECLIENTvalue000000001";
export const TEST_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
export const TEST_WEB_ORIGIN = "https://pocketq.test";
/** 선불 크레딧 C2 일반결제 테스트 키(가짜 — 실제 키 아님). 빌링 키와 다른 값. */
export const TEST_PAYMENT_SECRET_KEY = "test_sk_FAKEPAYMENTsecret000000001";
export const TEST_PAYMENT_CLIENT_KEY = "test_ck_FAKEPAYMENTclient000000001";
/** 충전 웹훅 테스트 보안 키(64자 hex, 실제 키 아님). */
export const TEST_PAYMENT_WEBHOOK_SECRET = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

export function openCreditPaymentConfig(): CreditPaymentConfigResult {
  return evaluateCreditPaymentConfig({
    secretKey: TEST_PAYMENT_SECRET_KEY,
    clientKey: TEST_PAYMENT_CLIENT_KEY,
    billingSecretKey: TEST_SECRET_KEY,
    liveKeysAllowed: false,
    webOrigin: TEST_WEB_ORIGIN,
    nodeEnv: "test",
  });
}

export const OPEN_CHECKOUT_SETTINGS: CheckoutSettings = {
  checkoutOpensAt: kst("2026-12-01T00:00"),
  paidTermsVersion: "terms-v1.2",
  refundPolicyVersion: "refund-v1",
  refundNotice: "결제 후 7일 안에 이용 기록이 없으면 전액 환불해요.",
  refundPolicyUrl: "https://pocketq.test/refund",
};

export function openConfig(): CheckoutConfigResult {
  return evaluateCheckoutConfig({
    enabled: true,
    secretKey: TEST_SECRET_KEY,
    clientKey: TEST_CLIENT_KEY,
    liveKeysAllowed: false,
    encryptionKey: TEST_ENCRYPTION_KEY,
    webOrigin: TEST_WEB_ORIGIN,
    nodeEnv: "test",
  });
}

export class RecordingNotifier implements GuardianNotifier {
  available = true;
  readonly requests: ConsentRequestMessage[] = [];
  readonly receipts: DecisionReceiptMessage[] = [];
  sendConsentRequest(message: ConsentRequestMessage): Promise<void> {
    this.requests.push(message);
    return Promise.resolve();
  }
  sendDecisionReceipt(message: DecisionReceiptMessage): Promise<void> {
    this.receipts.push(message);
    return Promise.resolve();
  }
  /** 마지막 동의 요청 링크의 토큰. */
  lastConsentToken(): string {
    const link = this.requests[this.requests.length - 1]?.link ?? "";
    return link.slice(link.lastIndexOf("/") + 1);
  }
  lastRevokeToken(): string {
    const link = [...this.receipts].reverse().find((r) => r.revokeLink)?.revokeLink ?? "";
    return new URL(link).pathname.split("/").pop() ?? "";
  }
}

export interface Harness {
  app: Express;
  store: InMemoryBillingStore;
  toss: FakeToss;
  /** 토스 클라이언트를 만든(요청한) 횟수. 결제가 닫혀 있으면 0이어야 한다. */
  tossFactoryCalls(): number;
  notifier: RecordingNotifier;
  deps: BillingPhase2Deps;
  /** 정책 2026-12 P1b: 결제·Apple·보호자 동의의 `consent_events` 메모리 저장소. */
  consent: FakeConsentRepository;
  setNow(date: Date): void;
  now(): Date;
  /** 3A: 가짜 App Store + Sandbox 허용 목록 조작. `options.apple`이 없으면 Apple 기능은 닫혀 있다(기존 테스트 불변). */
  apple: {
    world: FakeAppleWorld;
    config: AppleConfigResult;
    allowSandbox(userId: string): void;
  };
  /**
   * 만 19세 미만 Basic 결제 정책(약관 v1.2 제6조의8 제2항). 하네스 기본은 **열림**(기존 보호자 동의 흐름 테스트 유지) —
   * 운영 기본(`createDefaultBillingDeps`)은 닫힘이다. 닫힘 동작은 `setMinorPaymentOpen(false)`로 확인한다.
   */
  setMinorPaymentOpen(open: boolean): void;
  /**
   * 보호자 승인·새 결제에 보호자 본인확인이 필요한지(운영은 미성년 Basic 열림과 같다). 하네스 기본은 **false**(예전 이메일 동의 흐름 테스트 유지).
   * 본인확인 흐름은 `setGuardianIdentityRequired(true)`로 본다.
   */
  setGuardianIdentityRequired(required: boolean): void;
  /** 가짜 포트원 본인인증 조회(id별 결과를 정한다). 본인확인 서비스는 열려 있다(`TEST_PORTONE_*`). */
  identityVerifier: FakeIdentityVerifier;
  identity: IdentityVerificationService;
  /** 선불 크레딧 C2(`options.credits`가 있을 때만 앱에 연결된다): 메모리 크레딧·주문 저장소와 가짜 토스 일반결제. */
  credits: {
    store: FakeCreditStore;
    toss: FakeTossPaymentClient;
    /** 일반결제 클라이언트를 만든 횟수(닫혀 있으면 0). */
    factoryCalls(): number;
  };
}

export const TEST_CRON_SECRET = "test-cron-secret-VALUE-0001";
export const TEST_ADMIN_TOKEN = "test-admin-token-VALUE-0001";
/** 테스트 전용 웹훅 보안 키(64자 hex — 토스 보안 키 형식 흉내, 실제 키 아님). */
export const TEST_WEBHOOK_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

export interface HarnessOptions {
  /** env USER_IMMEDIATE_REFUND_ENABLED(정책 2026-12 P1). 기본 false. */
  immediateRefund?: boolean;
  /** env BILLING_RENEWALS_ENABLED. 하네스 기본 true(메모리 DB 스위치도 기본 열림·dry-run 아님 — 갱신 테스트용). */
  renewalsEnabled?: boolean;
  access?: { cronSecret: string; adminToken: string; adminUserIds: readonly string[] };
  adminUserIds?: readonly string[];
  now?: Date;
  config?: CheckoutConfigResult;
  checkoutSettings?: CheckoutSettings | null;
  trustProxyHops?: number;
  /** 3-2 웹훅 서명 키(기본 TEST_WEBHOOK_SECRET, ""면 닫힘)·해석 방식. */
  webhook?: { secret?: string; keyFormat?: "utf8" | "hex" };
  /** 3-2 가짜 토스 옵션(빌링키 삭제 웹훅 흉내 등). */
  toss?: { onBillingKeyDeleted?: (billingKey: string) => void };
  /** 보호자 안내 발송기 교체(예: fetch를 주입한 NCP 발송기). 기본은 RecordingNotifier(`h.notifier`). */
  guardianNotifier?: GuardianNotifier;
  /** 만 19세 미만 Basic 결제 정책 초기값(기본 true — 열림). */
  minorPaymentOpen?: boolean;
  /** 선불 크레딧 C2를 연결한다. paymentConfig 기본 = 테스트 일반결제 키(열림). 생략하면 C2는 기본(닫힘) 구성. */
  credits?: { paymentConfig?: CreditPaymentConfigResult; webhookSecret?: string; reviewUserIds?: readonly string[] };
  /** 3A Apple을 연다(테스트 루트·가짜 App Store·온라인 검사 끔). 기본 닫힘. */
  apple?: {
    acceptedEnvironments?: string;
    sandboxAllowedUserIds?: readonly string[];
    /** DB 스위치 apple_iap_enabled(기본 true). */
    iapEnabled?: boolean;
    /** plans.apple_product_id(기본 TEST_PRODUCT_ID, null이면 미설정). */
    productId?: string | null;
    processBudgetMs?: number;
  };
}

/** 테스트 전용 EC 키(.p8 형식 흉내, 매 실행 새로 만든다 — 실제 Apple 키 아님). */
function testPrivateKeyBase64(): string {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return Buffer.from(privateKey.export({ type: "pkcs8", format: "pem" }).toString(), "utf8").toString("base64");
}

export function createHarness(options: HarnessOptions = {}): Harness {
  let now = options.now ?? kst("2027-01-10T14:00");
  const clock = () => now;
  const store = createInMemoryBillingStore({
    clock,
    settings: PAID_SETTINGS,
    checkoutSettings: options.checkoutSettings === undefined ? OPEN_CHECKOUT_SETTINGS : options.checkoutSettings,
  });
  const toss = createFakeTossClient({
    approvedAt: () => clock().toISOString(),
    ...(options.toss?.onBillingKeyDeleted ? { onBillingKeyDeleted: options.toss.onBillingKeyDeleted } : {}),
  });
  let factoryCalls = 0;
  const tossFactory: TossClientFactory = () => {
    factoryCalls += 1;
    return toss.client;
  };
  const notifier = new RecordingNotifier();
  let minorOpen = options.minorPaymentOpen ?? true;
  let identityRequired = false;
  const minorPayment: MinorPaymentPolicy = {
    isMinorPaymentOpen: () => minorOpen,
    requiresGuardianIdentity: () => identityRequired,
    assertMinorPaymentOpen: (ageDeclaration) => fixedMinorPaymentPolicy(minorOpen).assertMinorPaymentOpen(ageDeclaration),
  };
  const identityVerifier = new FakeIdentityVerifier();
  const identity = createIdentityVerificationService(
    { enabled: true, apiSecret: "", storeId: TEST_PORTONE_STORE_ID, channelKey: TEST_PORTONE_CHANNEL_KEY },
    identityVerifier,
  );
  const consent = new FakeConsentRepository(clock);
  const creditStore = new FakeCreditStore();
  creditStore.nowMs = () => clock().getTime();
  creditStore.guardianHooks = store.creditGuardianHooks;
  creditStore.settings = { ...creditStore.settings, enabled: true };
  const tossPayment = new FakeTossPaymentClient();
  tossPayment.now = clock;
  let paymentFactoryCalls = 0;
  const world = createFakeAppleWorld({ clock });
  const appleOptions = options.apple;
  const sandboxAllowed = new Set<string>(appleOptions?.sandboxAllowedUserIds ?? []);
  const appleConfig: AppleConfigResult = appleOptions
    ? evaluateAppleConfig(
        {
          enabled: true,
          bundleId: TEST_BUNDLE_ID,
          appAppleId: String(TEST_APP_APPLE_ID),
          keyId: "TESTKEYID1",
          issuerId: "00000000-0000-4000-8000-00000000test",
          privateKeyBase64: testPrivateKeyBase64(),
          acceptedEnvironments: appleOptions.acceptedEnvironments ?? "Production,Sandbox",
          sandboxAllowedUserIds: [],
          onlineChecks: false,
        },
        () => ({ ok: true, certificates: [TEST_ROOT_DER] }),
      )
    : APPLE_CLOSED;
  if (appleConfig.ok) (appleConfig.config as { sandboxAllowedUserIds: ReadonlySet<string> }).sandboxAllowedUserIds = sandboxAllowed;
  store.setAppleIapEnabled(appleOptions?.iapEnabled ?? true);
  store.setAppleProductId(appleOptions && appleOptions.productId !== undefined ? appleOptions.productId : TEST_PRODUCT_ID);
  const clientsFactory = createLazyAppleClientsFactory((config) => ({
    verifier: createLibraryVerifier({
      rootCertificates: config.rootCertificates,
      bundleId: config.bundleId,
      appAppleId: config.appAppleId,
      acceptedEnvironments: config.acceptedEnvironments,
      onlineChecks: false,
    }),
    raw: world.raw,
  }));
  const deps = createBillingPhase2Deps({
    config: options.config ?? openConfig(),
    repo: store.repo,
    ops: store.opsRepo,
    renewalsEnabled: options.renewalsEnabled ?? true,
    immediateRefundEnabled: options.immediateRefund === true,
    basicRefundRepo: store.basicRefundRepo,
    consentRepo: consent,
    minorPayment,
    // 예전 하네스 동작 유지: Apple 구매 자격·충전도 같은 토글을 따른다(운영 분리는 createMinorPaymentPolicies 단위 테스트).
    minorApplePayment: minorPayment,
    minorCreditPayment: minorPayment,
    identity,
    access: options.access ?? { cronSecret: TEST_CRON_SECRET, adminToken: TEST_ADMIN_TOKEN, adminUserIds: options.adminUserIds ?? [] },
    guardianRepo: store.guardianRepo,
    notifier: options.guardianNotifier ?? notifier,
    tossFactory,
    entitlement: createEntitlementService({ repo: store.entitlementRepo, clock }),
    clock,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 5))),
    confirmWaitMs: 3_000,
    confirmPollMs: 5,
    tossWebhook: { secret: options.webhook?.secret ?? TEST_WEBHOOK_SECRET, ...(options.webhook?.keyFormat ? { keyFormat: options.webhook.keyFormat } : {}) },
    nowMs: () => clock().getTime(),
    reconcileSleep: () => Promise.resolve(),
    ...(options.credits
      ? {
          credits: {
            paymentConfig: options.credits.paymentConfig ?? openCreditPaymentConfig(),
            encryptionKey: Buffer.from(TEST_ENCRYPTION_KEY, "base64"),
            credits: creditStore,
            orders: creditStore,
            paymentFactory: () => {
              paymentFactoryCalls += 1;
              return tossPayment;
            },
            webhook: { secret: options.credits.webhookSecret ?? TEST_PAYMENT_WEBHOOK_SECRET },
            ...(options.credits.reviewUserIds ? { reviewUserIds: options.credits.reviewUserIds } : {}),
          },
        }
      : {}),
    apple: {
      config: appleConfig,
      repo: store.appleRepo,
      clientsFactory,
      ...(appleOptions?.processBudgetMs !== undefined ? { processBudgetMs: appleOptions.processBudgetMs } : {}),
    },
  });
  const app = createApp(new FakeLLMAdapter(), undefined, {
    billing: deps,
    ...(options.trustProxyHops !== undefined ? { trustProxyHops: options.trustProxyHops } : {}),
  });
  return {
    app,
    store,
    toss,
    tossFactoryCalls: () => factoryCalls,
    notifier,
    deps,
    consent,
    setNow(date) {
      now = date;
    },
    now: clock,
    apple: {
      world,
      config: appleConfig,
      allowSandbox(userId) {
        sandboxAllowed.add(userId);
      },
    },
    setMinorPaymentOpen(open) {
      minorOpen = open;
    },
    setGuardianIdentityRequired(required) {
      identityRequired = required;
    },
    identityVerifier,
    identity,
    credits: { store: creditStore, toss: tossPayment, factoryCalls: () => paymentFactoryCalls },
  };
}
