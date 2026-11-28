import {
  APIException,
  AppStoreServerAPIClient,
  Environment,
  SignedDataVerifier,
  VerificationException,
  VerificationStatus,
} from "@apple/app-store-server-library";
import type { AppleRuntimeConfig } from "./appleConfig";
import {
  AppleApiError,
  AppleVerificationError,
  type AppleEnvironment,
  type AppleRawServerApi,
  type AppleVerificationReason,
  type AppleVerifier,
  type VerifiedNotification,
  type VerifiedRenewalInfo,
  type VerifiedTransaction,
} from "./applePorts";

/**
 * `@apple/app-store-server-library`(3.1.0, CJS — Node ESM named import 확인) 어댑터. 라이브러리를 import하는 곳은 이 파일뿐이다.
 *
 * 스파이크 확인(계획 §9.1-1):
 * - `new SignedDataVerifier(rootsDER[], enableOnlineChecks, environment, bundleId, appAppleId?)` — Production은 appAppleId가 없으면 생성자가 throw.
 * - 검증: x5c 길이 3(앞 2개만 사용, 루트는 우리가 준 목록과 대조), 리프 OID 1.2.840.113635.100.6.11.1·중간 OID 1.2.840.113635.100.6.2.1,
 *   중간 CA:true, ES256 서명(jsonwebtoken, EC 공개키), 그다음 bundleId·environment(알림은 appAppleId도) 비교.
 * - 온라인 검사를 끄면 인증서 유효 기간을 payload `signedDate` 기준으로 본다. 켜면 현재 시각 + OCSP(node-fetch, 30초) — 네트워크 실패는 RETRYABLE.
 * - **Xcode·LocalTesting 환경 검증기는 서명 검증을 건너뛴다.** 그래서 이 어댑터는 Production·Sandbox 검증기만 만들고, payload 환경이
 *   받아들일 목록에 없으면 라이브러리에 넘기기 전에 거부한다.
 * - payload의 environment는 검증기 선택에만 쓴다(서명 검증 없이 읽음). 선택된 검증기가 environment 일치를 다시 확인하므로 위조로 바꿔 끼울 수 없다.
 */

const LIB_ENV: Record<AppleEnvironment, Environment> = { Production: Environment.PRODUCTION, Sandbox: Environment.SANDBOX };

function reasonOf(status: VerificationStatus): { reason: AppleVerificationReason; retryable: boolean } {
  switch (status) {
    case VerificationStatus.INVALID_APP_IDENTIFIER:
      return { reason: "bundle", retryable: false };
    case VerificationStatus.INVALID_ENVIRONMENT:
      return { reason: "environment", retryable: false };
    case VerificationStatus.INVALID_CHAIN_LENGTH:
    case VerificationStatus.INVALID_CERTIFICATE:
      return { reason: "chain", retryable: false };
    case VerificationStatus.RETRYABLE_VERIFICATION_FAILURE:
      return { reason: "signature", retryable: true };
    case VerificationStatus.VERIFICATION_FAILURE:
      return { reason: "signature", retryable: false };
    default:
      return { reason: "malformed", retryable: false };
  }
}

function mapVerificationError(error: unknown): AppleVerificationError {
  if (error instanceof AppleVerificationError) return error;
  if (error instanceof VerificationException) {
    const { reason, retryable } = reasonOf(error.status);
    return new AppleVerificationError(reason, retryable);
  }
  return new AppleVerificationError("malformed");
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** 서명 검증 없이 payload만 읽는다 — **검증기 선택에만** 쓴다. */
export function peekJwsPayload(jws: string): Record<string, unknown> | null {
  const parts = jws.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    return asRecord(JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")));
  } catch {
    return null;
  }
}

function envOf(value: unknown): AppleEnvironment | null {
  return value === "Production" || value === "Sandbox" ? value : null;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function date(value: unknown): Date | null {
  const n = num(value);
  return n === null ? null : new Date(n);
}

export function toVerifiedTransaction(payload: Record<string, unknown>): VerifiedTransaction {
  const transactionId = str(payload["transactionId"]);
  const originalTransactionId = str(payload["originalTransactionId"]);
  const bundleId = str(payload["bundleId"]);
  const productId = str(payload["productId"]);
  const signedDate = date(payload["signedDate"]);
  const environment = envOf(payload["environment"]);
  if (!transactionId || !originalTransactionId || !bundleId || !productId || !signedDate || !environment) {
    throw new AppleVerificationError("malformed");
  }
  return {
    transactionId,
    originalTransactionId,
    bundleId,
    productId,
    type: str(payload["type"]) ?? "",
    environment,
    purchaseDate: date(payload["purchaseDate"]),
    expiresDate: date(payload["expiresDate"]),
    signedDate,
    appAccountToken: str(payload["appAccountToken"]),
    inAppOwnershipType: str(payload["inAppOwnershipType"]),
    revocationDate: date(payload["revocationDate"]),
    revocationReason: num(payload["revocationReason"]),
    transactionReason: str(payload["transactionReason"]),
    webOrderLineItemId: str(payload["webOrderLineItemId"]),
    priceMilli: num(payload["price"]),
    currency: str(payload["currency"]),
    payload,
  };
}

export function toVerifiedRenewalInfo(payload: Record<string, unknown>): VerifiedRenewalInfo {
  const originalTransactionId = str(payload["originalTransactionId"]);
  const signedDate = date(payload["signedDate"]);
  const environment = envOf(payload["environment"]);
  if (!originalTransactionId || !signedDate || !environment) throw new AppleVerificationError("malformed");
  const retry = payload["isInBillingRetryPeriod"];
  return {
    originalTransactionId,
    environment,
    autoRenewStatus: num(payload["autoRenewStatus"]),
    autoRenewProductId: str(payload["autoRenewProductId"]),
    isInBillingRetryPeriod: typeof retry === "boolean" ? retry : null,
    gracePeriodExpiresDate: date(payload["gracePeriodExpiresDate"]),
    expirationIntent: num(payload["expirationIntent"]),
    priceIncreaseStatus: num(payload["priceIncreaseStatus"]),
    signedDate,
    payload,
  };
}

export interface LibraryVerifierOptions {
  rootCertificates: Buffer[];
  bundleId: string;
  appAppleId: number | null;
  acceptedEnvironments: readonly AppleEnvironment[];
  onlineChecks: boolean;
}

export function createLibraryVerifier(options: LibraryVerifierOptions): AppleVerifier {
  const verifiers = new Map<AppleEnvironment, SignedDataVerifier>();

  function verifierFor(environment: AppleEnvironment | null): SignedDataVerifier {
    if (!environment || !options.acceptedEnvironments.includes(environment)) throw new AppleVerificationError("environment");
    let verifier = verifiers.get(environment);
    if (!verifier) {
      verifier = new SignedDataVerifier(options.rootCertificates, options.onlineChecks, LIB_ENV[environment], options.bundleId, options.appAppleId ?? undefined);
      verifiers.set(environment, verifier);
    }
    return verifier;
  }

  async function decodeTransaction(verifier: SignedDataVerifier, jws: string): Promise<VerifiedTransaction> {
    try {
      const decoded = await verifier.verifyAndDecodeTransaction(jws);
      return toVerifiedTransaction(asRecord(decoded) ?? {});
    } catch (error) {
      throw mapVerificationError(error);
    }
  }

  async function decodeRenewal(verifier: SignedDataVerifier, jws: string): Promise<VerifiedRenewalInfo> {
    try {
      const decoded = await verifier.verifyAndDecodeRenewalInfo(jws);
      return toVerifiedRenewalInfo(asRecord(decoded) ?? {});
    } catch (error) {
      throw mapVerificationError(error);
    }
  }

  return {
    async verifyTransaction(jws) {
      return decodeTransaction(verifierFor(envOf(peekJwsPayload(jws)?.["environment"])), jws);
    },
    async verifyRenewalInfo(jws) {
      return decodeRenewal(verifierFor(envOf(peekJwsPayload(jws)?.["environment"])), jws);
    },
    async verifyNotification(signedPayload): Promise<VerifiedNotification> {
      const peeked = peekJwsPayload(signedPayload);
      const section = asRecord(peeked?.["data"]) ?? asRecord(peeked?.["summary"]);
      const verifier = verifierFor(envOf(section?.["environment"]));
      let decoded: Record<string, unknown>;
      try {
        decoded = asRecord(await verifier.verifyAndDecodeNotification(signedPayload)) ?? {};
      } catch (error) {
        throw mapVerificationError(error);
      }
      const notificationUUID = str(decoded["notificationUUID"]);
      const notificationType = str(decoded["notificationType"]);
      const signedDate = date(decoded["signedDate"]);
      const data = asRecord(decoded["data"]);
      const summary = asRecord(decoded["summary"]);
      const environment = envOf((data ?? summary)?.["environment"]);
      if (!notificationUUID || !notificationType || !signedDate || !environment) throw new AppleVerificationError("malformed");
      const signedTx = str(data?.["signedTransactionInfo"]);
      const signedRenewal = str(data?.["signedRenewalInfo"]);
      const transaction = signedTx ? await decodeTransaction(verifier, signedTx) : null;
      const renewalInfo = signedRenewal ? await decodeRenewal(verifier, signedRenewal) : null;
      return {
        notificationUUID,
        notificationType,
        subtype: str(decoded["subtype"]),
        signedDate,
        environment,
        status: num(data?.["status"]),
        transaction,
        renewalInfo,
        isSummary: summary !== null,
        payload: {
          notificationType,
          subtype: str(decoded["subtype"]),
          notificationUUID,
          version: str(decoded["version"]),
          signedDate: signedDate.getTime(),
          data: data
            ? {
                environment,
                bundleId: str(data["bundleId"]),
                appAppleId: num(data["appAppleId"]),
                status: num(data["status"]),
                transactionInfo: transaction?.payload ?? null,
                renewalInfo: renewalInfo?.payload ?? null,
              }
            : null,
          summary: summary ? { environment } : null,
        },
      };
    },
  };
}

function mapApiError(error: unknown): AppleApiError {
  if (error instanceof AppleApiError) return error;
  if (error instanceof APIException) return new AppleApiError(error.httpStatusCode, typeof error.apiError === "number" ? error.apiError : null);
  return new AppleApiError(null);
}

export interface LibraryServerApiOptions {
  privateKeyPem: string;
  keyId: string;
  issuerId: string;
  bundleId: string;
}

/** App Store Server API(JWT 인증은 라이브러리가 만든다). 비밀 키는 이 클로저 밖으로 나가지 않는다. */
export function createLibraryRawServerApi(options: LibraryServerApiOptions): AppleRawServerApi {
  const clients = new Map<AppleEnvironment, AppStoreServerAPIClient>();
  function client(environment: AppleEnvironment): AppStoreServerAPIClient {
    let existing = clients.get(environment);
    if (!existing) {
      existing = new AppStoreServerAPIClient(options.privateKeyPem, options.keyId, options.issuerId, options.bundleId, LIB_ENV[environment]);
      clients.set(environment, existing);
    }
    return existing;
  }
  async function call<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      throw mapApiError(error);
    }
  }
  return {
    getAllSubscriptionStatuses: (environment, transactionId) =>
      call(async () => {
        const response = await client(environment).getAllSubscriptionStatuses(transactionId);
        return (response.data ?? []).flatMap((group) =>
          (group.lastTransactions ?? []).map((item) => ({
            originalTransactionId: item.originalTransactionId ?? null,
            status: typeof item.status === "number" ? item.status : null,
            signedTransactionInfo: item.signedTransactionInfo ?? null,
            signedRenewalInfo: item.signedRenewalInfo ?? null,
          })),
        );
      }),
    getTransactionInfo: (environment, transactionId) =>
      call(async () => (await client(environment).getTransactionInfo(transactionId)).signedTransactionInfo ?? null),
    getNotificationHistory: (environment, range, paginationToken) =>
      call(async () => {
        const response = await client(environment).getNotificationHistory(paginationToken, {
          startDate: range.startDate.getTime(),
          endDate: range.endDate.getTime(),
        });
        return {
          signedPayloads: (response.notificationHistory ?? []).flatMap((item) => (item.signedPayload ? [item.signedPayload] : [])),
          paginationToken: response.paginationToken ?? null,
          hasMore: response.hasMore === true,
        };
      }),
    requestTestNotification: (environment) => call(async () => (await client(environment).requestTestNotification()).testNotificationToken ?? null),
    getTestNotificationStatus: (environment, token) =>
      call(async () => {
        const response = await client(environment).getTestNotificationStatus(token);
        return {
          sendAttempts: (response.sendAttempts ?? []).map((attempt) => ({
            attemptDate: typeof attempt.attemptDate === "number" ? new Date(attempt.attemptDate).toISOString() : null,
            result: typeof attempt.sendAttemptResult === "string" ? attempt.sendAttemptResult : null,
          })),
        };
      }),
  };
}

/** 운영 조립: 설정이 열렸을 때만 부른다(resolveAppleClients). */
export function createLibraryAppleClients(config: AppleRuntimeConfig): { verifier: AppleVerifier; raw: AppleRawServerApi } {
  return {
    verifier: createLibraryVerifier({
      rootCertificates: config.rootCertificates,
      bundleId: config.bundleId,
      appAppleId: config.appAppleId,
      acceptedEnvironments: config.acceptedEnvironments,
      onlineChecks: config.onlineChecks,
    }),
    raw: createLibraryRawServerApi({ privateKeyPem: config.privateKeyPem, keyId: config.keyId, issuerId: config.issuerId, bundleId: config.bundleId }),
  };
}
