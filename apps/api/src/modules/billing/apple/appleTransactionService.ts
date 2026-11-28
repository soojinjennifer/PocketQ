import type { AppleTransactionOutcome, AppleTransactionRequest, AppleTransactionResponse } from "shared-types";
import type { AppleBillingRepository } from "../../../infrastructure/persistence/appleBillingRepository";
import type { BillingCheckoutRepository } from "../../../infrastructure/persistence/billingCheckoutRepository";
import type { AppleConfigResult } from "../../../infrastructure/payments/apple/appleConfig";
import type { AppleClientsFactory } from "../../../infrastructure/payments/apple/resolveAppleClients";
import { AppError } from "../../../shared/errors/AppError";
import type { AuthenticatedUser } from "../../../shared/types/auth-user";
import type { EntitlementService } from "../getEntitlement";
import { billingAlert } from "../opsAlert";
import { requireAppleConfig, toUserError } from "./appleErrors";
import { assertOurProduct, PLAN_ID, type AppleSync } from "./appleSync";

/**
 * `POST /api/billing/apple/transactions`(계획 §4.3, L1 §6A.2·§6A.3): 첫 구매·미완료 거래(Transaction.updates)·복원 공통.
 * 1 env 설정 → 2 JWS 검증(실패 400 `apple_transaction_invalid`) → 3 상품·유형 → 4 appAccountToken = 내 customer_key
 * (null이면 이미 나에게 연결된 otid만, DA-2) → 5 재조회 sync → 6 RPC가 다른 계정 연결이면 409.
 * 같은 거래를 다시 보내도 RPC가 upsert·단조성 검사를 하므로 행 수와 결과가 같다(멱등).
 * DB 스위치 `apple_iap_enabled`는 보지 않는다 — Apple이 이미 청구한 거래를 버리면 안 된다(계획 §3.2).
 */

export interface AppleTransactionDeps {
  config: AppleConfigResult;
  clientsFactory: AppleClientsFactory;
  appleRepo: AppleBillingRepository;
  repo: BillingCheckoutRepository;
  entitlement: EntitlementService;
  sync: AppleSync;
}

export interface AppleTransactionService {
  submit(user: AuthenticatedUser, input: AppleTransactionRequest): Promise<AppleTransactionResponse>;
}

const OWNED_BY_OTHER = () =>
  new AppError("apple_transaction_owned_by_other_user", "이 App Store 구독은 다른 PocketQ 계정에 연결돼 있어요. 구매한 계정으로 로그인해 주세요.", 409);

const NOTICES: Partial<Record<AppleTransactionOutcome, string>> = {
  other_provider_conflict:
    "웹에서 결제한 구독이 이용 중이라 이번 App Store 결제는 이용 권한에 반영되지 않았어요. 중복 결제는 App Store(Apple)에 환불을 요청할 수 있어요.",
  other_apple_subscription:
    "다른 Apple ID로 결제한 구독이 이미 이용 중이에요. 중복 결제는 App Store(Apple)에 환불을 요청할 수 있어요.",
  sandbox_not_allowed: "테스트 환경 결제라 이용 권한에 반영되지 않았어요.",
};

export function createAppleTransactionService(deps: AppleTransactionDeps): AppleTransactionService {
  const { clientsFactory, appleRepo, repo, entitlement, sync } = deps;

  return {
    async submit(user, input) {
      const config = requireAppleConfig(deps.config);
      try {
        const { verifier } = clientsFactory(config);
        const tx = await verifier.verifyTransaction(input.signedTransaction);
        assertOurProduct(tx, await appleRepo.getAppleProductId(PLAN_ID));

        const customerKey = await repo.ensureCustomerKey(user.id);
        if (tx.appAccountToken !== null) {
          if (tx.appAccountToken.toLowerCase() !== customerKey.toLowerCase()) {
            billingAlert("apple_owned_by_other_user", { userId: user.id, otid: tx.originalTransactionId, detail: "appAccountToken 불일치" });
            throw OWNED_BY_OTHER();
          }
        } else {
          const binding = await appleRepo.getBinding(tx.originalTransactionId);
          if (binding?.userId !== user.id) {
            billingAlert("apple_owned_by_other_user", { userId: user.id, otid: tx.originalTransactionId, detail: "appAccountToken 없음·연결 없음(DA-2)" });
            throw OWNED_BY_OTHER();
          }
        }

        const { result } = await sync.sync({
          config,
          userId: user.id,
          environment: tx.environment,
          originalTransactionId: tx.originalTransactionId,
          transactionId: tx.transactionId,
          appAccountToken: tx.appAccountToken,
          boundVia: "transaction",
        });
        if (result.outcome === "owned_by_other_user") throw OWNED_BY_OTHER();

        let outcome: AppleTransactionOutcome;
        switch (result.outcome) {
          case "applied":
          case "stale":
            outcome = result.status === "active" || result.status === "cancel_scheduled" || result.status === "past_due" || result.status === "refunded" ? result.status : "expired";
            break;
          default:
            outcome = result.outcome;
        }
        const { decision } = await entitlement.getEntitlement(user);
        const reflected = result.outcome === "applied" || result.outcome === "stale";
        return {
          outcome,
          basicActive: decision.state === "basic_active",
          currentPeriodEnd: reflected && result.currentPeriodEnd ? result.currentPeriodEnd.toISOString() : null,
          finish: true,
          notice: NOTICES[outcome] ?? null,
        };
      } catch (error) {
        throw toUserError(error);
      }
    },
  };
}
