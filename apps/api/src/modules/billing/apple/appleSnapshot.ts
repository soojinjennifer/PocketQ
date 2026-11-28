import type { SubscriptionStatus } from "shared-types";
import type { SubscriptionStatusItem, VerifiedTransaction } from "../../../infrastructure/payments/apple/applePorts";

/**
 * Apple 재조회 결과 → `subscriptions` 상태 결정(계획 §2.2, L1 §6A.4). **이 함수가 단일 기준**이다 — 알림 본문이 아니라
 * `getAllSubscriptionStatuses` + 검증된 renewalInfo·transactionInfo로 정한다. 알림 유형과 결과가 다르면 호출 측이 mismatch 알림을 보낸다.
 *
 * | Apple status | renewalInfo | status | period_end |
 * | 1 Active | autoRenewStatus=1 | active | 최신 거래 expiresDate |
 * | 1 Active | autoRenewStatus=0 | cancel_scheduled | expiresDate |
 * | 4 Billing Grace Period | — | past_due | gracePeriodExpiresDate (없으면 expiresDate) |
 * | 3 Billing Retry | — | past_due | expiresDate(이미 지남 → 권한 없음) |
 * | 2 Expired | — | expired | expiresDate |
 * | 5 Revoked, 현재 거래가 환불(revocationDate, 가족 공유 아님) | — | refunded | revocationDate |
 * | 5 Revoked, 가족 공유 철회 등 | — | expired(+알림) | revocationDate |
 * DA-6: 과거 갱신 거래 하나만 환불되면 Apple 상태는 Active 그대로 → 구독은 바뀌지 않고 그 거래만 refunded로 기록된다.
 */

export const APPLE_STATUS = { ACTIVE: 1, EXPIRED: 2, BILLING_RETRY: 3, GRACE: 4, REVOKED: 5 } as const;

export interface AppleSnapshot {
  status: Exclude<SubscriptionStatus, "incomplete">;
  periodStart: Date | null;
  periodEnd: Date | null;
  autoRenew: boolean | null;
  statusCode: number;
  graceExpiresAt: Date | null;
  signedAt: Date;
  lastTransactionId: string;
  /** Revoked인데 환불이 아닌 경우(가족 공유 철회 등) — 운영 알림 대상. */
  revokedWithoutRefund: boolean;
}

function laterOf(a: Date, b: Date | null): Date {
  return b && b.getTime() > a.getTime() ? b : a;
}

export function isRefundedTransaction(tx: Pick<VerifiedTransaction, "revocationDate" | "inAppOwnershipType">): boolean {
  return tx.revocationDate !== null && tx.inAppOwnershipType !== "FAMILY_SHARED";
}

export function transactionStatus(tx: Pick<VerifiedTransaction, "revocationDate" | "inAppOwnershipType">): "paid" | "refunded" | "revoked" {
  if (tx.revocationDate === null) return "paid";
  return tx.inAppOwnershipType === "FAMILY_SHARED" ? "revoked" : "refunded";
}

export function deriveAppleSnapshot(item: SubscriptionStatusItem): AppleSnapshot {
  const tx = item.transaction;
  const renewal = item.renewalInfo;
  const signedAt = laterOf(tx.signedDate, renewal?.signedDate ?? null);
  const base = {
    periodStart: tx.purchaseDate,
    autoRenew: renewal?.autoRenewStatus === null || renewal?.autoRenewStatus === undefined ? null : renewal.autoRenewStatus === 1,
    statusCode: item.status,
    graceExpiresAt: renewal?.gracePeriodExpiresDate ?? null,
    signedAt,
    lastTransactionId: tx.transactionId,
    revokedWithoutRefund: false,
  };
  switch (item.status) {
    case APPLE_STATUS.ACTIVE:
      return { ...base, status: renewal?.autoRenewStatus === 0 ? "cancel_scheduled" : "active", periodEnd: tx.expiresDate };
    case APPLE_STATUS.GRACE:
      return { ...base, status: "past_due", periodEnd: renewal?.gracePeriodExpiresDate ?? tx.expiresDate };
    case APPLE_STATUS.BILLING_RETRY:
      return { ...base, status: "past_due", periodEnd: tx.expiresDate };
    case APPLE_STATUS.REVOKED: {
      const refunded = isRefundedTransaction(tx);
      return { ...base, status: refunded ? "refunded" : "expired", periodEnd: tx.revocationDate ?? tx.expiresDate, revokedWithoutRefund: !refunded };
    }
    default:
      return { ...base, status: "expired", periodEnd: tx.expiresDate };
  }
}

/**
 * 알림 유형별 기대 상태(테스트 매트릭스·불일치 감지, 계획 §2.2 두 번째 표). null이면 기대값이 없다(재조회 결과를 그대로 따른다).
 */
export function expectedFromNotification(type: string, subtype: string | null): readonly SubscriptionStatus[] | null {
  switch (type) {
    case "SUBSCRIBED":
    case "DID_RENEW":
      return ["active", "cancel_scheduled"];
    case "DID_CHANGE_RENEWAL_STATUS":
      if (subtype === "AUTO_RENEW_DISABLED") return ["cancel_scheduled", "expired"];
      if (subtype === "AUTO_RENEW_ENABLED") return ["active"];
      return null;
    case "DID_FAIL_TO_RENEW":
      return ["past_due", "expired"];
    case "GRACE_PERIOD_EXPIRED":
      return ["past_due", "expired"];
    case "EXPIRED":
      return ["expired"];
    case "REVOKE":
      return ["expired", "refunded"];
    default:
      return null;
  }
}

/** 재조회·반영하는 알림 유형. 나머지(TEST·CONSUMPTION_REQUEST·RENEWAL_EXTENDED·REFUND_DECLINED·OFFER_REDEEMED 등)는 ignored(계획 §2.2). */
export const SYNC_NOTIFICATION_TYPES: ReadonlySet<string> = new Set([
  "SUBSCRIBED",
  "DID_RENEW",
  "DID_CHANGE_RENEWAL_STATUS",
  "DID_CHANGE_RENEWAL_PREF",
  "DID_FAIL_TO_RENEW",
  "GRACE_PERIOD_EXPIRED",
  "EXPIRED",
  "REFUND",
  "REFUND_REVERSED",
  "REVOKE",
]);

/** 기록만 하는 유형(상태 변화 없음). 미성년이면 운영 알림(재동의 필요, L1 :523). */
export const RECORD_ONLY_NOTIFICATION_TYPES: ReadonlySet<string> = new Set(["PRICE_INCREASE"]);

/** Apple price(1/1000 단위) → 통화 기본 단위 정수. */
export function priceFromMilli(milli: number | null): number | null {
  return milli === null ? null : Math.round(milli / 1000);
}
