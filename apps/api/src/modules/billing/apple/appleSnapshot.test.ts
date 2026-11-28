import { describe, expect, it } from "vitest";
import type { SubscriptionStatusItem, VerifiedRenewalInfo, VerifiedTransaction } from "../../../infrastructure/payments/apple/applePorts";
import { deriveAppleSnapshot, expectedFromNotification, priceFromMilli, transactionStatus } from "./appleSnapshot";

const purchase = new Date("2027-01-15T05:00:00Z");
const expires = new Date("2027-02-15T05:00:00Z");
const grace = new Date("2027-02-20T05:00:00Z");
const revoked = new Date("2027-01-20T05:00:00Z");

function item(status: number, tx: Partial<VerifiedTransaction> = {}, renewal: Partial<VerifiedRenewalInfo> | null = {}): SubscriptionStatusItem {
  const transaction: VerifiedTransaction = {
    transactionId: "t1",
    originalTransactionId: "o1",
    bundleId: "b",
    productId: "p",
    type: "Auto-Renewable Subscription",
    environment: "Sandbox",
    purchaseDate: purchase,
    expiresDate: expires,
    signedDate: new Date("2027-01-16T00:00:00Z"),
    appAccountToken: null,
    inAppOwnershipType: "PURCHASED",
    revocationDate: null,
    revocationReason: null,
    transactionReason: "PURCHASE",
    webOrderLineItemId: null,
    priceMilli: 27_000_000,
    currency: "KRW",
    payload: {},
    ...tx,
  };
  const renewalInfo: VerifiedRenewalInfo | null =
    renewal === null
      ? null
      : {
          originalTransactionId: "o1",
          environment: "Sandbox",
          autoRenewStatus: 1,
          autoRenewProductId: "p",
          isInBillingRetryPeriod: false,
          gracePeriodExpiresDate: null,
          expirationIntent: null,
          priceIncreaseStatus: null,
          signedDate: new Date("2027-01-16T00:00:01Z"),
          payload: {},
          ...renewal,
        };
  return { originalTransactionId: "o1", status, transaction, renewalInfo };
}

describe("deriveAppleSnapshot — L1 §6A.4 재조회 결정표(계획 §2.2)", () => {
  it.each([
    ["1 Active + 자동 갱신 켬", item(1), "active", expires],
    ["1 Active + 자동 갱신 끔", item(1, {}, { autoRenewStatus: 0 }), "cancel_scheduled", expires],
    ["4 Grace", item(4, {}, { gracePeriodExpiresDate: grace }), "past_due", grace],
    ["3 Billing Retry", item(3), "past_due", expires],
    ["2 Expired", item(2), "expired", expires],
    ["5 Revoked(환불)", item(5, { revocationDate: revoked, revocationReason: 0 }), "refunded", revoked],
    ["5 Revoked(가족 공유 철회)", item(5, { revocationDate: revoked, inAppOwnershipType: "FAMILY_SHARED" }), "expired", revoked],
  ])("%s → %s", (_label, input, status, end) => {
    const snapshot = deriveAppleSnapshot(input);
    expect(snapshot.status).toBe(status);
    expect(snapshot.periodEnd).toEqual(end);
    expect(snapshot.periodStart).toEqual(purchase);
  });

  it("서명 시각은 거래·renewalInfo 중 늦은 쪽, 가족 공유 철회는 알림 대상 표시", () => {
    expect(deriveAppleSnapshot(item(1)).signedAt).toEqual(new Date("2027-01-16T00:00:01Z"));
    expect(deriveAppleSnapshot(item(5, { revocationDate: revoked, inAppOwnershipType: "FAMILY_SHARED" })).revokedWithoutRefund).toBe(true);
    expect(deriveAppleSnapshot(item(1, {}, null)).autoRenew).toBeNull();
  });

  it("거래 상태·가격 변환", () => {
    expect(transactionStatus({ revocationDate: null, inAppOwnershipType: "PURCHASED" })).toBe("paid");
    expect(transactionStatus({ revocationDate: revoked, inAppOwnershipType: "PURCHASED" })).toBe("refunded");
    expect(transactionStatus({ revocationDate: revoked, inAppOwnershipType: "FAMILY_SHARED" })).toBe("revoked");
    expect(priceFromMilli(27_000_000)).toBe(27000);
    expect(priceFromMilli(null)).toBeNull();
  });

  it("알림 유형별 기대 상태", () => {
    expect(expectedFromNotification("DID_CHANGE_RENEWAL_STATUS", "AUTO_RENEW_DISABLED")).toContain("cancel_scheduled");
    expect(expectedFromNotification("EXPIRED", "VOLUNTARY")).toEqual(["expired"]);
    expect(expectedFromNotification("REFUND", null)).toBeNull();
  });
});
