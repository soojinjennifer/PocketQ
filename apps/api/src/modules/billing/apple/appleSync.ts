import type { BillingCheckoutRepository } from "../../../infrastructure/persistence/billingCheckoutRepository";
import type { GuardianConsentRepository } from "../../../infrastructure/persistence/guardianConsentRepository";
import type {
  AppleBillingRepository,
  AppleBoundVia,
  AppleTransactionInput,
  ApplySnapshotResult,
} from "../../../infrastructure/persistence/appleBillingRepository";
import { entitlementAllowed, type AppleRuntimeConfig } from "../../../infrastructure/payments/apple/appleConfig";
import {
  AppleVerificationError,
  AUTO_RENEWABLE_TYPE,
  type AppleEnvironment,
  type VerifiedTransaction,
} from "../../../infrastructure/payments/apple/applePorts";
import type { AppleClientsFactory } from "../../../infrastructure/payments/apple/resolveAppleClients";
import { billingAlert } from "../opsAlert";
import { deriveAppleSnapshot, priceFromMilli, transactionStatus, type AppleSnapshot } from "./appleSnapshot";

/**
 * 공통 동기화(계획 §3.1 appleSync): 재조회(getAllSubscriptionStatuses + getTransactionInfo, 응답 JWS 재검증) → 스냅샷 →
 * 샌드박스 판정 → RPC(billing_apple_apply_snapshot) → 운영 알림·미성년 표시. transactions POST·알림·대사가 함께 쓴다.
 * Apple API 호출 중에는 어떤 DB 잠금도 잡지 않는다(RPC 하나가 트랜잭션 하나).
 */

export const PLAN_ID = "basic_monthly";
const ENTITLING = new Set(["active", "cancel_scheduled", "past_due"]);

export interface AppleSyncDeps {
  clientsFactory: AppleClientsFactory;
  appleRepo: AppleBillingRepository;
  repo: BillingCheckoutRepository;
  guardianRepo: GuardianConsentRepository;
  clock: () => Date;
}

export interface SyncInput {
  config: AppleRuntimeConfig;
  userId: string;
  environment: AppleEnvironment;
  originalTransactionId: string;
  /** 다시 조회할 특정 거래(앱이 보낸 거래·알림의 거래). 최신 거래와 다르면 getTransactionInfo로 최신 값을 받는다. */
  transactionId: string | null;
  appAccountToken: string | null;
  boundVia: AppleBoundVia;
}

export interface SyncResult {
  result: ApplySnapshotResult;
  snapshot: AppleSnapshot;
}

export function toTransactionInput(tx: VerifiedTransaction): AppleTransactionInput {
  return {
    transactionId: tx.transactionId,
    originalTransactionId: tx.originalTransactionId,
    productId: tx.productId,
    purchaseDate: tx.purchaseDate,
    expiresDate: tx.expiresDate,
    price: priceFromMilli(tx.priceMilli),
    currency: tx.currency,
    revocationDate: tx.revocationDate,
    revocationReason: tx.revocationReason === null ? null : String(tx.revocationReason),
    appAccountToken: tx.appAccountToken,
    signedDate: tx.signedDate,
    transactionReason: tx.transactionReason,
    webOrderLineItemId: tx.webOrderLineItemId,
    inAppOwnershipType: tx.inAppOwnershipType,
    status: transactionStatus(tx),
    rawPayload: tx.payload,
  };
}

/** 우리 앱의 자동 갱신 구독 상품 거래인지(계획 §4.3-3). 아니면 AppleVerificationError(product|type). */
export function assertOurProduct(tx: VerifiedTransaction, productId: string | null): void {
  if (tx.type !== AUTO_RENEWABLE_TYPE) throw new AppleVerificationError("type");
  if (!productId || tx.productId !== productId) throw new AppleVerificationError("product");
}

export interface AppleSync {
  sync(input: SyncInput): Promise<SyncResult>;
}

export function createAppleSync(deps: AppleSyncDeps): AppleSync {
  const { clientsFactory, appleRepo, repo, guardianRepo, clock } = deps;

  async function markMinor(userId: string, result: ApplySnapshotResult, otid: string): Promise<void> {
    if (!result.subscriptionId || !result.status || !ENTITLING.has(result.status)) return;
    const profile = await repo.getProfile(userId);
    if (profile?.ageDeclaration !== "minor_under_19") {
      if (result.attention === "minor_without_guardian") await appleRepo.setSubscriptionAttention(result.subscriptionId, null);
      return;
    }
    const plan = await repo.getPlan(PLAN_ID);
    const approved = plan ? await guardianRepo.findApproved(userId, { planId: plan.id, amount: plan.amount, interval: plan.interval }) : null;
    if (approved) {
      if (result.attention === "minor_without_guardian") await appleRepo.setSubscriptionAttention(result.subscriptionId, null);
      return;
    }
    if (result.attention !== "minor_without_guardian" && result.attention !== "other_provider_conflict") {
      await appleRepo.setSubscriptionAttention(result.subscriptionId, "minor_without_guardian");
      result.attention = "minor_without_guardian";
      // L1 :503 — 기기 설정 재구독 등 앱 밖 경로로 동의 없이 구독됐다. 권한은 주고(Apple이 이미 청구) 운영자가 확인한다.
      billingAlert("apple_minor_without_guardian", { userId, subscriptionId: result.subscriptionId, otid });
    }
  }

  return {
    async sync(input) {
      const { config, userId, environment, originalTransactionId: otid } = input;
      const { api } = clientsFactory(config);
      const productId = await appleRepo.getAppleProductId(PLAN_ID);
      const status = await api.getSubscriptionStatus(environment, input.transactionId ?? otid, otid);
      const transactions = new Map<string, VerifiedTransaction>([[status.transaction.transactionId, status.transaction]]);
      if (input.transactionId && input.transactionId !== status.transaction.transactionId) {
        const fresh = await api.getTransactionInfo(environment, input.transactionId);
        if (fresh.originalTransactionId !== otid) throw new AppleVerificationError("malformed");
        transactions.set(fresh.transactionId, fresh);
      }
      try {
        assertOurProduct(status.transaction, productId);
      } catch (error) {
        billingAlert("apple_unknown_product", { userId, otid, detail: status.transaction.productId.slice(0, 60) });
        throw error;
      }
      const snapshot = deriveAppleSnapshot(status);
      const allowEntitlement = entitlementAllowed(config, environment, userId);
      const result = await appleRepo.applySnapshot({
        userId,
        originalTransactionId: otid,
        environment,
        productId: status.transaction.productId,
        appAccountToken: input.appAccountToken ?? status.transaction.appAccountToken,
        boundVia: input.boundVia,
        snapshot,
        transactions: [...transactions.values()].map(toTransactionInput),
        allowEntitlement,
        now: clock(),
      });

      switch (result.outcome) {
        case "other_provider_conflict":
          billingAlert("apple_other_provider_conflict", { userId, otid, subscriptionId: result.subscriptionId });
          break;
        case "other_apple_subscription":
          billingAlert("apple_other_apple_subscription", { userId, otid });
          break;
        case "owned_by_other_user":
          billingAlert("apple_owned_by_other_user", { userId, otid });
          break;
        case "sandbox_not_allowed":
          billingAlert("apple_sandbox_not_allowed", { userId, otid });
          break;
        case "applied":
          await markMinor(userId, result, otid);
          break;
        case "stale":
          break;
      }
      if (snapshot.revokedWithoutRefund && result.outcome === "applied") billingAlert("apple_revoke", { userId, otid, subscriptionId: result.subscriptionId });
      return { result, snapshot };
    },
  };
}
