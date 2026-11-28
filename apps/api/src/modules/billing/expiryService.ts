import type { BillingOpsRepository } from "../../infrastructure/persistence/billingOpsRepository";
import { billingAlert } from "./opsAlert";

/**
 * 만료 처리(G6). 기간이 끝난 토스 active·cancel_scheduled·past_due 구독을 expired로 바꾼다(진행 중 주문이 있으면 건너뛴다 — 대사가 먼저 정리).
 * - sweep: tick이 부른다. active였던 구독은 갱신을 놓친 것이므로 운영 알림(L1 §5.2 "결제일이 끝날 때까지 처리되지 않으면").
 * - expireForUser: 지연 만료 — start·preview·관리 조회·해지 전에 그 사용자만 먼저 정리해 재구독이 막히지 않게 한다.
 */
export const EXPIRY_SWEEP_LIMIT = 200;

export interface ExpiryService {
  sweep(): Promise<number>;
  expireForUser(userId: string): Promise<void>;
}

export function createExpiryService({ ops, clock }: { ops: BillingOpsRepository; clock: () => Date }): ExpiryService {
  return {
    async sweep() {
      const expired = await ops.expireLapsed(clock(), EXPIRY_SWEEP_LIMIT);
      for (const row of expired) {
        if (row.previousStatus === "active") {
          billingAlert("renewal_missed", { subscriptionId: row.subscriptionId, userId: row.userId, detail: "기간 종료까지 갱신이 처리되지 않아 만료" });
        }
      }
      return expired.length;
    },
    async expireForUser(userId) {
      await ops.expireLapsed(clock(), 5, userId);
    },
  };
}
