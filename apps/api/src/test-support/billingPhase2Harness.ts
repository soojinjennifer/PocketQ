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
import { kst, PAID_SETTINGS } from "./billingFixtures";
import { createInMemoryBillingStore, type InMemoryBillingStore } from "./inMemoryBillingStore";

export const TEST_SECRET_KEY = "test_sk_FAKESECRETvalue0000000001";
export const TEST_CLIENT_KEY = "test_ck_FAKECLIENTvalue000000001";
export const TEST_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
export const TEST_WEB_ORIGIN = "https://pocketq.test";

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
    return link.slice(link.lastIndexOf("/") + 1);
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
  setNow(date: Date): void;
  now(): Date;
}

export const TEST_CRON_SECRET = "test-cron-secret-VALUE-0001";
export const TEST_ADMIN_TOKEN = "test-admin-token-VALUE-0001";

export interface HarnessOptions {
  /** env BILLING_RENEWALS_ENABLED. 하네스 기본 true(메모리 DB 스위치도 기본 열림·dry-run 아님 — 갱신 테스트용). */
  renewalsEnabled?: boolean;
  access?: { cronSecret: string; adminToken: string; adminUserIds: readonly string[] };
  adminUserIds?: readonly string[];
  now?: Date;
  config?: CheckoutConfigResult;
  checkoutSettings?: CheckoutSettings | null;
  trustProxyHops?: number;
}

export function createHarness(options: HarnessOptions = {}): Harness {
  let now = options.now ?? kst("2027-01-10T14:00");
  const clock = () => now;
  const store = createInMemoryBillingStore({
    clock,
    settings: PAID_SETTINGS,
    checkoutSettings: options.checkoutSettings === undefined ? OPEN_CHECKOUT_SETTINGS : options.checkoutSettings,
  });
  const toss = createFakeTossClient({ approvedAt: () => clock().toISOString() });
  let factoryCalls = 0;
  const tossFactory: TossClientFactory = () => {
    factoryCalls += 1;
    return toss.client;
  };
  const notifier = new RecordingNotifier();
  const deps = createBillingPhase2Deps({
    config: options.config ?? openConfig(),
    repo: store.repo,
    ops: store.opsRepo,
    renewalsEnabled: options.renewalsEnabled ?? true,
    access: options.access ?? { cronSecret: TEST_CRON_SECRET, adminToken: TEST_ADMIN_TOKEN, adminUserIds: options.adminUserIds ?? [] },
    guardianRepo: store.guardianRepo,
    notifier,
    tossFactory,
    entitlement: createEntitlementService({ repo: store.entitlementRepo, clock }),
    clock,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 5))),
    confirmWaitMs: 3_000,
    confirmPollMs: 5,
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
    setNow(date) {
      now = date;
    },
    now: clock,
  };
}
