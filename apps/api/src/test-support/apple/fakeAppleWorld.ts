/**
 * 테스트 전용 가짜 App Store(계획 §3.4-4). `AppleRawServerApi`를 구현하고 응답 JWS를 테스트 PKI로 서명한다 —
 * 그래서 fake 경로에서도 실제 라이브러리 검증기(테스트 루트 주입, 온라인 검사 끔)가 실행된다. 네트워크 호출 없음.
 * 시나리오: purchase → renew / setAutoRenew / billingRetry / grace / expire / refund / reverseRefund / revokeFamily, 알림 서명, 알림 이력 페이지,
 * failNext(429·500·404·401·network), 호출 기록.
 */
import { randomUUID } from "node:crypto";
import { AppleApiError, type AppleEnvironment, type AppleRawServerApi, type RawStatusItem } from "../../infrastructure/payments/apple/applePorts";
import {
  notificationPayload,
  renewalPayload,
  signJws,
  SIGNERS,
  TEST_APP_APPLE_ID,
  TEST_BUNDLE_ID,
  TEST_PRODUCT_ID,
  transactionPayload,
  type TestSigner,
} from "./appleJwsFixtures";

interface FakeTx {
  transactionId: string;
  originalTransactionId: string;
  purchaseDate: Date;
  expiresDate: Date;
  appAccountToken: string | null;
  revocationDate: Date | null;
  revocationReason: number | null;
  ownership: string;
  productId: string;
  reason: string;
}

interface FakeSub {
  otid: string;
  environment: AppleEnvironment;
  status: number;
  autoRenew: 0 | 1;
  graceExpiresAt: Date | null;
  transactions: FakeTx[];
}

export interface PurchaseOptions {
  appAccountToken: string | null;
  environment?: AppleEnvironment;
  purchaseDate: Date;
  expiresDate: Date;
  autoRenew?: 0 | 1;
  productId?: string;
  ownership?: string;
}

let seq = 0;
function nextTxId(): string {
  seq += 1;
  return `2000000${String(seq).padStart(9, "0")}`;
}

export function createFakeAppleWorld(options: { clock: () => Date; signer?: TestSigner }) {
  const { clock } = options;
  let signerForResponses: TestSigner = options.signer ?? SIGNERS.valid;
  const subs = new Map<string, FakeSub>();
  const history: { environment: AppleEnvironment; signedPayload: string; at: Date }[] = [];
  const failures: (number | null)[] = [];
  const calls: { method: string; environment: AppleEnvironment; arg: string }[] = [];
  let historyPageSize = 2;
  let testToken = 0;

  function findByTx(transactionId: string): { sub: FakeSub; tx: FakeTx } | null {
    for (const sub of subs.values()) {
      const tx = sub.transactions.find((t) => t.transactionId === transactionId);
      if (tx) return { sub, tx };
    }
    return null;
  }

  function latest(sub: FakeSub): FakeTx {
    const tx = sub.transactions[sub.transactions.length - 1];
    if (!tx) throw new Error("fake sub without transactions");
    return tx;
  }

  function signTx(sub: FakeSub, tx: FakeTx, overrides: Record<string, unknown> = {}, signer = signerForResponses): string {
    return signJws(
      {
        ...transactionPayload({
          transactionId: tx.transactionId,
          originalTransactionId: tx.originalTransactionId,
          environment: sub.environment,
          purchaseDate: tx.purchaseDate,
          expiresDate: tx.expiresDate,
          signedDate: clock(),
          appAccountToken: tx.appAccountToken,
          inAppOwnershipType: tx.ownership,
          revocationDate: tx.revocationDate,
          revocationReason: tx.revocationReason,
          productId: tx.productId,
          transactionReason: tx.reason,
        }),
        ...overrides,
      },
      signer,
    );
  }

  function signRenewal(sub: FakeSub): string {
    return signJws(
      renewalPayload({
        originalTransactionId: sub.otid,
        environment: sub.environment,
        autoRenewStatus: sub.autoRenew,
        signedDate: clock(),
        gracePeriodExpiresDate: sub.graceExpiresAt,
        isInBillingRetryPeriod: sub.status === 3 || sub.status === 4,
        productId: latest(sub).productId,
      }),
      signerForResponses,
    );
  }

  function maybeFail(method: string, environment: AppleEnvironment, arg: string): void {
    calls.push({ method, environment, arg });
    if (failures.length > 0) {
      const status = failures.shift();
      throw new AppleApiError(status ?? null);
    }
  }

  function requireSub(otid: string): FakeSub {
    const sub = subs.get(otid);
    if (!sub) throw new Error(`fake apple: unknown otid ${otid}`);
    return sub;
  }

  const raw: AppleRawServerApi = {
    async getAllSubscriptionStatuses(environment, transactionId) {
      await Promise.resolve();
      maybeFail("getAllSubscriptionStatuses", environment, transactionId);
      const found = findByTx(transactionId);
      if (!found || found.sub.environment !== environment) throw new AppleApiError(404, 4040010);
      const sub = found.sub;
      const item: RawStatusItem = { originalTransactionId: sub.otid, status: sub.status, signedTransactionInfo: signTx(sub, latest(sub)), signedRenewalInfo: signRenewal(sub) };
      return [item];
    },
    async getTransactionInfo(environment, transactionId) {
      await Promise.resolve();
      maybeFail("getTransactionInfo", environment, transactionId);
      const found = findByTx(transactionId);
      if (!found || found.sub.environment !== environment) throw new AppleApiError(404, 4040010);
      return signTx(found.sub, found.tx);
    },
    async getNotificationHistory(environment, range, paginationToken) {
      await Promise.resolve();
      maybeFail("getNotificationHistory", environment, paginationToken ?? "");
      const all = history.filter((h) => h.environment === environment && h.at.getTime() >= range.startDate.getTime() && h.at.getTime() <= range.endDate.getTime());
      const start = paginationToken ? Number(paginationToken) : 0;
      const page = all.slice(start, start + historyPageSize);
      const next = start + historyPageSize;
      return { signedPayloads: page.map((h) => h.signedPayload), paginationToken: next < all.length ? String(next) : null, hasMore: next < all.length };
    },
    async requestTestNotification(environment) {
      await Promise.resolve();
      maybeFail("requestTestNotification", environment, "");
      testToken += 1;
      return `test-token-${testToken}`;
    },
    async getTestNotificationStatus(environment, token) {
      await Promise.resolve();
      maybeFail("getTestNotificationStatus", environment, token);
      return { sendAttempts: [{ attemptDate: clock().toISOString(), result: "SUCCESS" }] };
    },
  };

  return {
    raw,
    calls,
    /** 다음 n번의 API 호출을 실패시킨다(null = 네트워크 오류). */
    failNext(status: number | null, times = 1): void {
      for (let i = 0; i < times; i += 1) failures.push(status);
    },
    setHistoryPageSize(size: number): void {
      historyPageSize = size;
    },
    /** 응답 서명자를 바꾼다(위조 응답 시나리오). */
    useResponseSigner(signer: TestSigner): void {
      signerForResponses = signer;
    },
    purchase(o: PurchaseOptions): { otid: string; transactionId: string; signedTransaction: string } {
      const transactionId = nextTxId();
      const sub: FakeSub = {
        otid: transactionId,
        environment: o.environment ?? "Sandbox",
        status: 1,
        autoRenew: o.autoRenew ?? 1,
        graceExpiresAt: null,
        transactions: [
          {
            transactionId,
            originalTransactionId: transactionId,
            purchaseDate: o.purchaseDate,
            expiresDate: o.expiresDate,
            appAccountToken: o.appAccountToken,
            revocationDate: null,
            revocationReason: null,
            ownership: o.ownership ?? "PURCHASED",
            productId: o.productId ?? TEST_PRODUCT_ID,
            reason: "PURCHASE",
          },
        ],
      };
      subs.set(transactionId, sub);
      return { otid: transactionId, transactionId, signedTransaction: signTx(sub, latest(sub), {}, SIGNERS.valid) };
    },
    /** 앱(기기)이 받는 거래 JWS. overrides로 payload를 바꿀 수 있다(서명은 유효). */
    signedTransaction(transactionId: string, overrides: Record<string, unknown> = {}, signer: TestSigner = SIGNERS.valid): string {
      const found = findByTx(transactionId);
      if (!found) throw new Error("unknown tx");
      return signTx(found.sub, found.tx, overrides, signer);
    },
    renew(otid: string, period: { purchaseDate: Date; expiresDate: Date }): string {
      const sub = requireSub(otid);
      const prev = latest(sub);
      const transactionId = nextTxId();
      sub.transactions.push({ ...prev, transactionId, purchaseDate: period.purchaseDate, expiresDate: period.expiresDate, revocationDate: null, revocationReason: null, reason: "RENEWAL" });
      sub.status = 1;
      sub.graceExpiresAt = null;
      return transactionId;
    },
    setAutoRenew(otid: string, value: 0 | 1): void {
      requireSub(otid).autoRenew = value;
    },
    billingRetry(otid: string): void {
      requireSub(otid).status = 3;
    },
    grace(otid: string, until: Date): void {
      const sub = requireSub(otid);
      sub.status = 4;
      sub.graceExpiresAt = until;
    },
    expire(otid: string): void {
      const sub = requireSub(otid);
      sub.status = 2;
      sub.autoRenew = 0;
    },
    /** 거래 환불. 최신(현재 기간) 거래면 구독 상태도 Revoked(5)가 된다(DA-6). */
    refund(transactionId: string, at: Date): void {
      const found = findByTx(transactionId);
      if (!found) throw new Error("unknown tx");
      found.tx.revocationDate = at;
      found.tx.revocationReason = 0;
      if (latest(found.sub).transactionId === transactionId) found.sub.status = 5;
    },
    reverseRefund(transactionId: string): void {
      const found = findByTx(transactionId);
      if (!found) throw new Error("unknown tx");
      found.tx.revocationDate = null;
      found.tx.revocationReason = null;
      if (latest(found.sub).transactionId === transactionId) found.sub.status = 1;
    },
    revokeFamily(otid: string, at: Date): void {
      const sub = requireSub(otid);
      const tx = latest(sub);
      tx.ownership = "FAMILY_SHARED";
      tx.revocationDate = at;
      tx.revocationReason = null;
      sub.status = 5;
    },
    latestTransactionId(otid: string): string {
      return latest(requireSub(otid)).transactionId;
    },
    /** 알림 서명(현재 상태의 거래·renewalInfo 포함). recordInHistory면 알림 이력에도 남긴다. */
    notification(
      type: string,
      otid: string | null,
      o: { subtype?: string | null; transactionId?: string; uuid?: string; recordInHistory?: boolean; signer?: TestSigner; environment?: AppleEnvironment; bundleId?: string; appAppleId?: number } = {},
    ): { uuid: string; signedPayload: string } {
      const uuid = o.uuid ?? randomUUID();
      const sub = otid ? requireSub(otid) : null;
      const environment = o.environment ?? sub?.environment ?? "Sandbox";
      const tx = sub ? (o.transactionId ? sub.transactions.find((t) => t.transactionId === o.transactionId) : latest(sub)) : undefined;
      const signedPayload = signJws(
        notificationPayload({
          notificationType: type,
          subtype: o.subtype ?? null,
          notificationUUID: uuid,
          signedDate: clock(),
          environment,
          bundleId: o.bundleId ?? TEST_BUNDLE_ID,
          appAppleId: o.appAppleId ?? TEST_APP_APPLE_ID,
          ...(sub ? { status: sub.status } : {}),
          signedTransactionInfo: sub && tx ? signTx(sub, tx, {}, SIGNERS.valid) : null,
          signedRenewalInfo: sub ? signRenewal(sub) : null,
        }),
        o.signer ?? SIGNERS.valid,
      );
      if (o.recordInHistory !== false) history.push({ environment, signedPayload, at: clock() });
      return { uuid, signedPayload };
    },
  };
}

export type FakeAppleWorld = ReturnType<typeof createFakeAppleWorld>;
