import type { SupabaseClient } from "@supabase/supabase-js";
import type { BillingProvider, SubscriptionStatus } from "shared-types";
import { getSupabaseServerClient } from "../supabase/client";
import { isBillingCheckoutDatabaseActive } from "./billingCheckoutRepository";
import { getDefaultBillingOpsRepository, type BillingOpsRepository } from "./billingOpsRepository";
import { isMissingSchemaError } from "./billingRepository";
import { creditRepository, type CreditRepository } from "./creditRepository";

/**
 * 해외 서버 저장 동의 철회(=계정 삭제, 정책 2026-12 P1b D-4)의 막힘 확인에 필요한 결제 상태 읽기. 읽기만 한다 — 해지·환불·빌링키 삭제는
 * 하지 않는다(D-4 "환불 먼저, 그다음 삭제", D-5 빌링키 삭제 API는 부르지 않음).
 *
 * 결제 DB가 아직 활성화되지 않았으면(`server.ts`가 부르기 전, `createApp`만 쓰는 테스트·스크립트) Supabase를 부르지 않고 "없음"으로 본다.
 * 결제 테이블이 없으면(마이그레이션 적용 전) 결제 기록이 있을 수 없으므로 역시 "없음"이다. 그 밖의 오류는 던진다(호출부가 막음으로 처리).
 */

export interface WithdrawalSubscriptionSnapshot {
  provider: BillingProvider;
  status: SubscriptionStatus;
  currentPeriodEnd: Date | null;
}

export interface AccountWithdrawalReader {
  /** 진행 중(incomplete·active·cancel_scheduled·past_due) 구독, 없으면 가장 최근 구독. */
  latestSubscription(userId: string): Promise<WithdrawalSubscriptionSnapshot | null>;
  /** 이 회원 주문의 환불 중 requested·unknown·failed(확인 필요)가 있는지. */
  hasUnsettledRefund(userId: string): Promise<boolean>;
  /** 지금 쓸 수 있는 유상(paid)·무상(bonus) 크레딧 잔액(만료분 제외). */
  creditBalances(userId: string): Promise<{ paid: number; bonus: number }>;
}

/**
 * 환불이 끝나지 않은 상태(`payment_refunds.status`). failed는 운영 확인이 필요해 끝난 것으로 보지 않는다.
 * 이 상태가 있으면 철회를 막는다 — 계정을 지우면 `payment_orders.user_id`·`subscriptions.user_id`가 null이 되는데 주문·구독 매퍼
 * (`billingCheckoutRepository` mapOrder·mapSubscription의 requireStr)가 null을 거부해 환불 재전송·대사·관리자 환불이 그 주문을 읽지 못한다.
 */
export const UNSETTLED_REFUND_STATUSES = ["requested", "unknown", "failed"] as const;

export interface AccountWithdrawalReaderParts {
  client?: () => SupabaseClient;
  ops?: Pick<BillingOpsRepository, "getLatestSubscription">;
  credits?: Pick<CreditRepository, "getBalanceDetail">;
  /** 결제 DB가 활성화됐는지. 기본 `isBillingCheckoutDatabaseActive`. */
  databaseActive?: () => boolean;
}

export function createAccountWithdrawalReader(parts: AccountWithdrawalReaderParts = {}): AccountWithdrawalReader {
  const client = parts.client ?? getSupabaseServerClient;
  const ops = parts.ops ?? { getLatestSubscription: (userId: string) => getDefaultBillingOpsRepository().getLatestSubscription(userId) };
  const credits = parts.credits ?? creditRepository;
  const databaseActive = parts.databaseActive ?? isBillingCheckoutDatabaseActive;

  return {
    async latestSubscription(userId) {
      if (!databaseActive()) return null;
      try {
        const sub = await ops.getLatestSubscription(userId);
        return sub ? { provider: sub.provider, status: sub.status, currentPeriodEnd: sub.currentPeriodEnd } : null;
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

    async creditBalances(userId) {
      const detail = await credits.getBalanceDetail(userId);
      return { paid: detail.paid, bonus: detail.bonus };
    },
  };
}
