import type { SupabaseClient } from "@supabase/supabase-js";
import type { BillingProvider, SubscriptionStatus } from "shared-types";
import { getSupabaseServerClient } from "../supabase/client";
import { getDefaultBillingCheckoutRepository, isBillingCheckoutDatabaseActive, type BillingCheckoutRepository } from "./billingCheckoutRepository";
import { getDefaultBillingOpsRepository, type BillingOpsRepository } from "./billingOpsRepository";
import { isMissingSchemaError } from "./billingRepository";
import { creditOrderRepository, isCreditOrderDatabaseActive, type CreditOrderRepository } from "./creditOrderRepository";
import { creditRepository, type CreditRepository } from "./creditRepository";

/**
 * 해외 서버 저장 동의 철회(=계정 삭제, 정책 2026-12 P1b)의 막힘·안내 확인에 필요한 결제 상태 읽기. 읽기만 한다 — 해지·환불·빌링키 삭제는
 * 하지 않는다(D-5 빌링키 삭제 API는 부르지 않음).
 *
 * 결제 DB가 아직 활성화되지 않았으면(`server.ts`가 부르기 전, `createApp`만 쓰는 테스트·스크립트) Supabase를 부르지 않고 "없음"으로 본다.
 * 결제 테이블이 없으면(마이그레이션 적용 전) 결제 기록이 있을 수 없으므로 역시 "없음"이다. 그 밖의 오류는 던진다(호출부가 막음으로 처리).
 */

export interface WithdrawalSubscriptionSnapshot {
  id: string;
  provider: BillingProvider;
  status: SubscriptionStatus;
  currentPeriodEnd: Date | null;
}

export interface AccountWithdrawalReader {
  /** 진행 중(incomplete·active·cancel_scheduled·past_due) 구독, 없으면 가장 최근 구독. */
  latestSubscription(userId: string): Promise<WithdrawalSubscriptionSnapshot | null>;
  /** 이 회원 주문의 환불 중 requested·unknown·failed(확인 필요)가 있는지. 안내만 한다(막지 않음). */
  hasUnsettledRefund(userId: string): Promise<boolean>;
  /** 처리 중(pending·unknown) 주문이 걸린 구독 id. 없으면 null. */
  inflightOrderSubscriptionId(userId: string): Promise<string | null>;
  /** 승인 중(confirming·unknown)인 크레딧 충전 주문이 있는지(C2 D-6). */
  hasInflightCreditOrder(userId: string): Promise<boolean>;
  /**
   * 탈퇴 직전: 결제창만 열린(`pending`) 충전 주문을 `failed`(`ACCOUNT_WITHDRAWN`)로 닫는다(2026-12-20 오너 결정). 닫은 수를 돌려준다.
   * 토스는 우리 confirm 없이는 청구하지 않으므로, 닫힌 주문으로는 나중에 승인·지급이 일어나지 않는다. 없으면(테스트 fake) 건너뛴다.
   */
  closePendingCreditOrders?(userId: string): Promise<number>;
  /** 지금 쓸 수 있는 유상(paid)·무상(bonus) 크레딧 잔액(만료분 제외). */
  creditBalances(userId: string): Promise<{ paid: number; bonus: number }>;
}

/**
 * 환불이 끝나지 않은 상태(`payment_refunds.status`). failed는 운영 확인이 필요해 끝난 것으로 보지 않는다.
 * 철회를 막지 않는다(약관 v1.2 제11조 3항) — 계정을 지워도 주문·구독 매퍼가 null user_id를 받아 환불 재전송·대사·관리자 환불이 이어진다.
 */
export const UNSETTLED_REFUND_STATUSES = ["requested", "unknown", "failed"] as const;

export interface AccountWithdrawalReaderParts {
  client?: () => SupabaseClient;
  ops?: Pick<BillingOpsRepository, "getLatestSubscription">;
  checkout?: Pick<BillingCheckoutRepository, "findInflightOrder">;
  credits?: Pick<CreditRepository, "getBalanceDetail">;
  creditOrders?: Pick<CreditOrderRepository, "findInflightOrder" | "listUserOrders" | "markFailed">;
  /** 결제 DB가 활성화됐는지. 기본 `isBillingCheckoutDatabaseActive`. */
  databaseActive?: () => boolean;
  /** 크레딧 충전 주문 DB가 활성화됐는지. 기본 `isCreditOrderDatabaseActive`. */
  creditOrderDatabaseActive?: () => boolean;
}

export function createAccountWithdrawalReader(parts: AccountWithdrawalReaderParts = {}): AccountWithdrawalReader {
  const client = parts.client ?? getSupabaseServerClient;
  const ops = parts.ops ?? { getLatestSubscription: (userId: string) => getDefaultBillingOpsRepository().getLatestSubscription(userId) };
  const credits = parts.credits ?? creditRepository;
  const checkout = parts.checkout ?? { findInflightOrder: (userId: string) => getDefaultBillingCheckoutRepository().findInflightOrder(userId) };
  const databaseActive = parts.databaseActive ?? isBillingCheckoutDatabaseActive;
  const creditOrders = parts.creditOrders ?? creditOrderRepository;
  const creditOrderDatabaseActive = parts.creditOrderDatabaseActive ?? isCreditOrderDatabaseActive;

  return {
    async latestSubscription(userId) {
      if (!databaseActive()) return null;
      try {
        const sub = await ops.getLatestSubscription(userId);
        return sub ? { id: sub.id, provider: sub.provider, status: sub.status, currentPeriodEnd: sub.currentPeriodEnd } : null;
      } catch (error) {
        if (isMissingSchemaError(error)) return null;
        throw error;
      }
    },

    async hasUnsettledRefund(userId) {
      if (!databaseActive()) return false;
      // payment_refunds에는 회원 열이 없어 주문(payment_orders.user_id)으로 묶는다.
      const { data, error } = await client()
        .from("payment_refunds")
        .select("id, payment_orders!inner(user_id)")
        .eq("payment_orders.user_id", userId)
        .in("status", [...UNSETTLED_REFUND_STATUSES])
        .limit(1);
      if (error) {
        if (isMissingSchemaError(error)) return false;
        throw new Error(`payment_refunds select 실패(${typeof error.code === "string" ? error.code : "unknown"})`);
      }
      return Array.isArray(data) && data.length > 0;
    },

    async inflightOrderSubscriptionId(userId) {
      if (!databaseActive()) return null;
      try {
        const order = await checkout.findInflightOrder(userId);
        return order ? order.subscriptionId : null;
      } catch (error) {
        if (isMissingSchemaError(error)) return null;
        throw error;
      }
    },

    async hasInflightCreditOrder(userId) {
      // 테이블 없음(C2 SQL 적용 전)은 저장소가 빈 값으로 돌려준다. 그 밖의 오류는 던진다(fail-closed).
      if (!creditOrderDatabaseActive()) return false;
      return (await creditOrders.findInflightOrder(userId)) !== null;
    },

    async closePendingCreditOrders(userId) {
      if (!creditOrderDatabaseActive()) return 0;
      let closed = 0;
      for (const order of await creditOrders.listUserOrders(userId, ["pending"], 50)) {
        // pending에서만 바꾼다(CAS) — 그 사이 승인이 시작됐으면 그대로 두고 호출 측이 승인 중으로 다시 막는다.
        const marked = await creditOrders.markFailed(order.orderId, "ACCOUNT_WITHDRAWN", "회원 탈퇴로 충전 주문을 닫았어요.", ["pending"]);
        if (marked.outcome === "failed") closed += 1;
      }
      return closed;
    },

    async creditBalances(userId) {
      const detail = await credits.getBalanceDetail(userId);
      return { paid: detail.paid, bonus: detail.bonus };
    },
  };
}
