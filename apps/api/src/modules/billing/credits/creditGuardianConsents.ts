import type { CreditGuardianApproval, CreditGuardianConsentCurrentResponse } from "shared-types";
import type { GuardianConsentRecord, GuardianConsentRepository, GuardianCreditConditions } from "../../../infrastructure/persistence/guardianConsentRepository";
import type { CreditPackRecord } from "../../../infrastructure/persistence/creditRepository";
import { guardianCurrentResponse } from "../guardianCurrent";
import { maskName } from "../maskers";

/**
 * 만 19세 미만 충전 1건의 보호자 동의(L1 §6B.8, 2026-12-25). 동의 1건 = 충전 1건이고, 보호자가 본 조건(충전권·금액·크레딧·차감 조건)과
 * 지금 조건이 모두 같을 때만 쓴다. 여기 판정은 화면 안내와 주문 생성용이고, 마지막 확인과 사용 처리는 승인 직전 RPC
 * `credit_order_begin_confirm`이 잠금 안에서 한다(철회와 경합해도 둘 중 하나만 이긴다).
 */

/** 승인한 때부터 결제에 쓸 수 있는 시간. SQL `credit_guardian_consent_usable`의 7일과 같아야 한다. */
export const CREDIT_GUARDIAN_CONSENT_USABLE_MS = 7 * 24 * 60 * 60 * 1000;

type PackConditions = Pick<CreditPackRecord, "id" | "amount" | "credits" | "bonusCredits">;

function matches(conditions: GuardianCreditConditions | null, pack: PackConditions, pricingVersion: string): boolean {
  return (
    conditions !== null &&
    conditions.packId === pack.id &&
    conditions.amount === pack.amount &&
    conditions.credits === pack.credits &&
    conditions.bonusCredits === pack.bonusCredits &&
    conditions.pricingVersion === pricingVersion
  );
}

export interface CreditGuardianConsents {
  /** 이 충전권을 지금 조건으로 결제하는 데 쓸 수 있는 동의. 없으면 null. */
  findUsable(userId: string, pack: PackConditions, pricingVersion: string): Promise<GuardianConsentRecord | null>;
  /** 학생 화면용 상태: 가장 최근 요청 + 충전권별로 지금 쓸 수 있는 동의. */
  current(userId: string, packs: readonly PackConditions[], pricingVersion: string): Promise<CreditGuardianConsentCurrentResponse>;
}

export function createCreditGuardianConsents({
  guardianRepo,
  clock,
}: {
  guardianRepo: Pick<GuardianConsentRepository, "listUnusedCreditApprovals" | "getLatest" | "markExpired">;
  clock: () => Date;
}): CreditGuardianConsents {
  function listUsable(userId: string): Promise<GuardianConsentRecord[]> {
    return guardianRepo.listUnusedCreditApprovals(userId, new Date(clock().getTime() - CREDIT_GUARDIAN_CONSENT_USABLE_MS));
  }

  return {
    async findUsable(userId, pack, pricingVersion) {
      return (await listUsable(userId)).find((row) => matches(row.credit, pack, pricingVersion)) ?? null;
    },

    async current(userId, packs, pricingVersion) {
      const [rows, latest] = await Promise.all([listUsable(userId), guardianRepo.getLatest(userId, "credit_packs")]);
      const approvals = packs.flatMap((pack): CreditGuardianApproval[] => {
        const row = rows.find((candidate) => matches(candidate.credit, pack, pricingVersion));
        if (!row?.decidedAt) return [];
        return [
          {
            packId: pack.id,
            guardianNameMasked: maskName(row.guardianName),
            decidedAt: row.decidedAt.toISOString(),
            usableUntil: new Date(row.decidedAt.getTime() + CREDIT_GUARDIAN_CONSENT_USABLE_MS).toISOString(),
          },
        ];
      });
      // 이미 결제에 쓴 동의는 끝난 요청이다 — 다음 충전은 새로 요청한다.
      if (!latest || latest.consumedOrderId !== null) return { status: "none", approvals };
      const body = await guardianCurrentResponse(guardianRepo, latest, clock());
      // 승인됐지만 더 쓸 수 없는 동의(7일 지남·충전권 조건 변경)는 만료로 알린다.
      const stale = body.status === "approved" && !approvals.some((approval) => approval.packId === latest.credit?.packId);
      return { ...body, ...(stale ? { status: "expired" as const } : {}), ...(latest.credit ? { packId: latest.credit.packId } : {}), approvals };
    },
  };
}
