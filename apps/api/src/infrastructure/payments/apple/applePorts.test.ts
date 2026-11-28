/**
 * 검증된 Server API 래퍼(createVerifiedServerApi)의 재대조(3A QA LOW-4): Apple 응답 JWS가 서명은 유효해도 요청한 otid·거래 id·환경과 다르면 거부한다.
 */
import { describe, expect, it } from "vitest";
import {
  AppleVerificationError,
  createVerifiedServerApi,
  type AppleRawServerApi,
  type AppleVerifier,
  type VerifiedRenewalInfo,
  type VerifiedTransaction,
} from "./applePorts";

function tx(overrides: Partial<VerifiedTransaction> = {}): VerifiedTransaction {
  return {
    transactionId: "t1",
    originalTransactionId: "o1",
    bundleId: "b",
    productId: "p",
    type: "Auto-Renewable Subscription",
    environment: "Sandbox",
    purchaseDate: null,
    expiresDate: null,
    signedDate: new Date(0),
    appAccountToken: null,
    inAppOwnershipType: null,
    revocationDate: null,
    revocationReason: null,
    transactionReason: null,
    webOrderLineItemId: null,
    priceMilli: null,
    currency: null,
    payload: {},
    ...overrides,
  };
}

function renewal(overrides: Partial<VerifiedRenewalInfo> = {}): VerifiedRenewalInfo {
  return {
    originalTransactionId: "o1",
    environment: "Sandbox",
    autoRenewStatus: 1,
    autoRenewProductId: null,
    isInBillingRetryPeriod: null,
    gracePeriodExpiresDate: null,
    expirationIntent: null,
    priceIncreaseStatus: null,
    signedDate: new Date(0),
    payload: {},
    ...overrides,
  };
}

/** 서명 문자열 대신 JSON을 넘기고, 검증기는 그 JSON을 "검증된 값"으로 돌려주는 스텁. */
function setup(decodedTx: VerifiedTransaction, decodedRenewal: VerifiedRenewalInfo | null = renewal(), otidInList = "o1") {
  const verifier: AppleVerifier = {
    verifyTransaction: () => Promise.resolve(decodedTx),
    verifyRenewalInfo: () => Promise.resolve(decodedRenewal ?? renewal()),
    verifyNotification: () => Promise.reject(new Error("unused")),
  };
  const raw: AppleRawServerApi = {
    getAllSubscriptionStatuses: () =>
      Promise.resolve([{ originalTransactionId: otidInList, status: 1, signedTransactionInfo: "tx.jws", signedRenewalInfo: decodedRenewal ? "renewal.jws" : null }]),
    getTransactionInfo: () => Promise.resolve("tx.jws"),
    getNotificationHistory: () => Promise.resolve({ signedPayloads: [], paginationToken: null, hasMore: false }),
    requestTestNotification: () => Promise.resolve(null),
    getTestNotificationStatus: () => Promise.resolve({ sendAttempts: [] }),
  };
  return createVerifiedServerApi(raw, verifier);
}

async function reason(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "passed";
  } catch (error) {
    return error instanceof AppleVerificationError ? error.reason : "other";
  }
}

describe("createVerifiedServerApi — 응답 JWS 재대조", () => {
  it("정상: otid·환경이 맞으면 통과", async () => {
    expect(await reason(setup(tx()).getSubscriptionStatus("Sandbox", "t1", "o1"))).toBe("passed");
    expect(await reason(setup(tx()).getTransactionInfo("Sandbox", "t1"))).toBe("passed");
  });

  it("상태 목록에 요청한 otid가 없으면 not_found", async () => {
    expect(await reason(setup(tx(), renewal(), "other").getSubscriptionStatus("Sandbox", "t1", "o1"))).toBe("not_found");
  });

  it("목록 항목은 o1인데 서명된 거래 안의 otid가 다르면 malformed", async () => {
    expect(await reason(setup(tx({ originalTransactionId: "o2" })).getSubscriptionStatus("Sandbox", "t1", "o1"))).toBe("malformed");
  });

  it("renewalInfo 안의 otid가 다르면 malformed", async () => {
    expect(await reason(setup(tx(), renewal({ originalTransactionId: "o2" })).getSubscriptionStatus("Sandbox", "t1", "o1"))).toBe("malformed");
  });

  it("응답 거래의 환경이 요청 환경과 다르면 environment", async () => {
    expect(await reason(setup(tx({ environment: "Production" })).getSubscriptionStatus("Sandbox", "t1", "o1"))).toBe("environment");
    expect(await reason(setup(tx({ environment: "Production" })).getTransactionInfo("Sandbox", "t1"))).toBe("environment");
  });

  it("getTransactionInfo가 다른 거래 id를 돌려주면 malformed", async () => {
    expect(await reason(setup(tx({ transactionId: "t9" })).getTransactionInfo("Sandbox", "t1"))).toBe("malformed");
  });
});
