/**
 * 결제 3A Apple 포트(계획 §3.1). 서비스는 `@apple/app-store-server-library` 타입을 직접 보지 않고 이 파일의 타입만 쓴다.
 * 라이브러리 차이(ESM·이름·오류)는 `appleLibraryAdapter.ts` 한 곳에 가둔다.
 *
 * - `AppleVerifier`: 서명 검증(x5c 체인 → 우리가 준 루트, ES256, Apple OID, bundleId, environment, appAppleId) + 디코딩.
 * - `AppleRawServerApi`: App Store Server API 원본 응답(서명 문자열 그대로). 라이브러리 어댑터와 테스트 fake가 구현한다.
 * - `AppleServerApi`: 원본 응답의 signedTransactionInfo·signedRenewalInfo·signedPayload를 **반드시 검증기로 다시 검증**한 결과.
 */

export type AppleEnvironment = "Production" | "Sandbox";
export const APPLE_ENVIRONMENTS: readonly AppleEnvironment[] = ["Production", "Sandbox"];

/** 자동 갱신 구독 거래 type 값(App Store Server API `type`). */
export const AUTO_RENEWABLE_TYPE = "Auto-Renewable Subscription";

export interface VerifiedTransaction {
  transactionId: string;
  originalTransactionId: string;
  bundleId: string;
  productId: string;
  type: string;
  environment: AppleEnvironment;
  purchaseDate: Date | null;
  expiresDate: Date | null;
  signedDate: Date;
  appAccountToken: string | null;
  inAppOwnershipType: string | null;
  revocationDate: Date | null;
  revocationReason: number | null;
  transactionReason: string | null;
  webOrderLineItemId: string | null;
  /** Apple price(1/1000 단위). */
  priceMilli: number | null;
  currency: string | null;
  /** 검증·디코딩된 payload(서명 문자열이 아니다). DB raw_payload에 남긴다. */
  payload: Record<string, unknown>;
}

export interface VerifiedRenewalInfo {
  originalTransactionId: string;
  environment: AppleEnvironment;
  /** 1 켬, 0 끔. */
  autoRenewStatus: number | null;
  autoRenewProductId: string | null;
  isInBillingRetryPeriod: boolean | null;
  gracePeriodExpiresDate: Date | null;
  expirationIntent: number | null;
  priceIncreaseStatus: number | null;
  signedDate: Date;
  payload: Record<string, unknown>;
}

export interface VerifiedNotification {
  notificationUUID: string;
  notificationType: string;
  subtype: string | null;
  signedDate: Date;
  /** data(또는 summary)의 environment. */
  environment: AppleEnvironment;
  /** data.status(구독 상태 1~5). */
  status: number | null;
  transaction: VerifiedTransaction | null;
  renewalInfo: VerifiedRenewalInfo | null;
  /** summary 계열(대량 갱신 연장 등) 알림. otid가 없다. */
  isSummary: boolean;
  /** DB 저장용 요약(서명 문자열 없이 디코딩 값만). */
  payload: Record<string, unknown>;
}

export type AppleVerificationReason =
  | "signature"
  | "chain"
  | "bundle"
  | "environment"
  | "malformed"
  | "product"
  | "type"
  | "not_found";

/** 서명·식별 검증 실패. `retryable`이면 OCSP 네트워크 등 일시 오류(거래 POST는 502, 알림은 503). */
export class AppleVerificationError extends Error {
  readonly reason: AppleVerificationReason;
  readonly retryable: boolean;
  constructor(reason: AppleVerificationReason, retryable = false) {
    super(`apple verification failed: ${reason}`);
    this.name = "AppleVerificationError";
    this.reason = reason;
    this.retryable = retryable;
  }
}

/** App Store Server API 호출 실패. status는 HTTP 상태(네트워크 오류면 null). */
export class AppleApiError extends Error {
  readonly status: number | null;
  readonly apiError: number | null;
  readonly retryable: boolean;
  constructor(status: number | null, apiError: number | null = null) {
    super(`apple api error: ${status ?? "network"}${apiError !== null ? `/${apiError}` : ""}`);
    this.name = "AppleApiError";
    this.status = status;
    this.apiError = apiError;
    this.retryable = status === null || status === 429 || status >= 500;
  }
}

export interface AppleVerifier {
  verifyTransaction(jws: string): Promise<VerifiedTransaction>;
  verifyRenewalInfo(jws: string): Promise<VerifiedRenewalInfo>;
  /** 알림 본문 + 안에 든 signedTransactionInfo·signedRenewalInfo까지 검증한다. */
  verifyNotification(signedPayload: string): Promise<VerifiedNotification>;
}

export interface RawStatusItem {
  originalTransactionId: string | null;
  status: number | null;
  signedTransactionInfo: string | null;
  signedRenewalInfo: string | null;
}

export interface NotificationHistoryRange {
  startDate: Date;
  endDate: Date;
}

export interface RawNotificationHistoryPage {
  signedPayloads: string[];
  paginationToken: string | null;
  hasMore: boolean;
}

export interface TestNotificationStatus {
  sendAttempts: { attemptDate: string | null; result: string | null }[];
}

/** App Store Server API 원본(서명 문자열 그대로). 오류는 AppleApiError로 던진다. */
export interface AppleRawServerApi {
  getAllSubscriptionStatuses(environment: AppleEnvironment, transactionId: string): Promise<RawStatusItem[]>;
  /** signedTransactionInfo. */
  getTransactionInfo(environment: AppleEnvironment, transactionId: string): Promise<string | null>;
  getNotificationHistory(environment: AppleEnvironment, range: NotificationHistoryRange, paginationToken: string | null): Promise<RawNotificationHistoryPage>;
  requestTestNotification(environment: AppleEnvironment): Promise<string | null>;
  getTestNotificationStatus(environment: AppleEnvironment, token: string): Promise<TestNotificationStatus>;
}

export interface SubscriptionStatusItem {
  originalTransactionId: string;
  status: number;
  transaction: VerifiedTransaction;
  renewalInfo: VerifiedRenewalInfo | null;
}

/** 검증까지 끝낸 Server API. */
export interface AppleServerApi {
  getSubscriptionStatus(environment: AppleEnvironment, transactionId: string, originalTransactionId: string): Promise<SubscriptionStatusItem>;
  getTransactionInfo(environment: AppleEnvironment, transactionId: string): Promise<VerifiedTransaction>;
  getNotificationHistory(environment: AppleEnvironment, range: NotificationHistoryRange, paginationToken: string | null): Promise<RawNotificationHistoryPage>;
  requestTestNotification(environment: AppleEnvironment): Promise<string>;
  getTestNotificationStatus(environment: AppleEnvironment, token: string): Promise<TestNotificationStatus>;
}

/** 원본 API 응답을 검증기로 다시 검증한다(계획 §3.3 "응답 JWS도 반드시 재검증"). fake 경로에서도 검증기가 실행된다. */
export function createVerifiedServerApi(raw: AppleRawServerApi, verifier: AppleVerifier): AppleServerApi {
  return {
    async getSubscriptionStatus(environment, transactionId, originalTransactionId) {
      const items = await raw.getAllSubscriptionStatuses(environment, transactionId);
      const item = items.find((candidate) => candidate.originalTransactionId === originalTransactionId);
      if (!item?.signedTransactionInfo || item.status === null) throw new AppleVerificationError("not_found");
      const transaction = await verifier.verifyTransaction(item.signedTransactionInfo);
      const renewalInfo = item.signedRenewalInfo ? await verifier.verifyRenewalInfo(item.signedRenewalInfo) : null;
      if (transaction.originalTransactionId !== originalTransactionId || (renewalInfo && renewalInfo.originalTransactionId !== originalTransactionId)) {
        throw new AppleVerificationError("malformed");
      }
      if (transaction.environment !== environment) throw new AppleVerificationError("environment");
      return { originalTransactionId, status: item.status, transaction, renewalInfo };
    },
    async getTransactionInfo(environment, transactionId) {
      const signed = await raw.getTransactionInfo(environment, transactionId);
      if (!signed) throw new AppleVerificationError("not_found");
      const transaction = await verifier.verifyTransaction(signed);
      if (transaction.transactionId !== transactionId) throw new AppleVerificationError("malformed");
      if (transaction.environment !== environment) throw new AppleVerificationError("environment");
      return transaction;
    },
    getNotificationHistory: (environment, range, token) => raw.getNotificationHistory(environment, range, token),
    async requestTestNotification(environment) {
      const token = await raw.requestTestNotification(environment);
      if (!token) throw new AppleApiError(502);
      return token;
    },
    getTestNotificationStatus: (environment, token) => raw.getTestNotificationStatus(environment, token),
  };
}
