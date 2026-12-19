import type {
  OverseasStorageWithdrawalBlocker,
  OverseasStorageWithdrawalPreview,
  OverseasStorageWithdrawalRemaining,
} from "shared-types";
import { findConsentDocument, OVERSEAS_TRANSFER_DOCUMENT_VERSION, type OverseasTransferBundle } from "validation";
import type { AccountWithdrawalReader, WithdrawalSubscriptionSnapshot } from "../../infrastructure/persistence/accountWithdrawalRepository";
import type { ConsentRepository, NewConsentEvent } from "../../infrastructure/persistence/consentRepository";
import { AppError } from "../../shared/errors/AppError";

/**
 * 해외 서버 저장(국외 이전 storage) 동의 철회 = 계정 삭제(정책 2026-12 P1b, 오너 결정 D-4 "환불 먼저, 그다음 삭제").
 *
 * - preview: 막힘(아래 4종)이 있는지, 서버 문구, 삭제 전에 알려야 하는 남은 이용(`remaining`: 유상·무상 크레딧, Basic 기간 끝 —
 *   약관 v1.2 제11조 3항). 막혀 있으면 웹은 결제 관리 화면으로 안내한다.
 * - withdraw: 막힘을 **다시** 검사 → `consent_events`에 storage·ai_processing withdraw 두 행(한 번에, 멱등) → 계정 삭제(`auth.admin.deleteUser`).
 *   서버는 자동 해지·환불·빌링키 삭제를 하지 않는다(D-4·D-5). 삭제가 실패하면 500 — 같은 키로 다시 부르면 기록은 duplicate로 건너뛰고
 *   삭제만 다시 시도한다. 계정 삭제 뒤 결제·크레딧 기록은 FK set null로 법정 보관, 동의 기록(membership)은 파기 함수 대상이다.
 *
 * 막힘 판정 순서: 환불 진행 → 토스 이용 기간 → App Store 구독 기간 → 유상 크레딧(가장 구체적인 안내가 먼저).
 * 환불 진행(requested·unknown·failed)을 안내만으로 두지 않고 막는 이유: 계정을 지우면 주문·구독의 user_id가 null이 되고, 주문·구독 매퍼가
 * null user_id를 거부해 환불 재전송(`refundService.resolveOpen`)·즉시 해지 환불 실행·관리자 환불이 그 주문을 읽지 못한다.
 * 결제 상태를 읽지 못하면 지울 수 없다(되돌릴 수 없는 작업이라 fail-closed, 503).
 *
 * 문구는 초안이다(D-8, 오너·법률 검토 대기).
 */

export const WITHDRAWAL_MESSAGES: Record<OverseasStorageWithdrawalBlocker | "allowed", string> = {
  refund_in_progress: "진행 중인 환불이 있어요. 환불이 끝난 뒤 다시 시도해 주세요.",
  toss_paid_period: "Basic 이용 기간이 남아 있어요. 결제 관리에서 해지·환불을 먼저 마친 뒤 다시 시도해 주세요.",
  apple_subscription: "App Store 구독 기간이 남아 있어요. App Store에서 구독을 해지하고 이용 기간이 끝난 뒤 다시 시도해 주세요.",
  credits_remaining: "남은 유료 크레딧이 있어요. 크레딧 환불을 먼저 요청한 뒤 다시 시도해 주세요.",
  allowed: "해외 서버 저장 동의를 철회하면 계정과 학습 기록이 모두 삭제되고 되돌릴 수 없어요.",
};

const UNAVAILABLE_MESSAGE = "지금은 철회를 처리할 수 없어요. 잠시 후 다시 시도해 주세요.";

export interface OverseasStorageWithdrawalDeps {
  reader: AccountWithdrawalReader;
  consent: Pick<ConsentRepository, "insertEvents">;
  /** 계정 삭제. 실패하면 던진다. */
  deleteUser(userId: string): Promise<void>;
  clock?: () => Date;
}

export interface OverseasStorageWithdrawalService {
  preview(userId: string): Promise<OverseasStorageWithdrawalPreview>;
  withdraw(userId: string, idempotencyKey: string): Promise<void>;
}

/** 철회 기록 멱등 키. `POST /api/consents`(`self:`)와 구분되는 접두사라 클라이언트가 같은 키를 다른 제출에 써도 부딪히지 않는다. */
export function storageWithdrawalIdempotencyKey(userId: string, key: string, bundle: OverseasTransferBundle): string {
  return `storage-withdrawal:${userId}:${key}:${bundle}`;
}

function hasPeriodLeft(sub: WithdrawalSubscriptionSnapshot, now: Date, statuses: readonly string[]): boolean {
  return statuses.includes(sub.status) && sub.currentPeriodEnd !== null && sub.currentPeriodEnd.getTime() > now.getTime();
}

const TOSS_PAID_STATUSES = ["active", "cancel_scheduled", "past_due"] as const;
const APPLE_PAID_STATUSES = ["active", "cancel_scheduled"] as const;

export function createOverseasStorageWithdrawalService(deps: OverseasStorageWithdrawalDeps): OverseasStorageWithdrawalService {
  const clock = deps.clock ?? (() => new Date());

  interface WithdrawalState {
    blocker: OverseasStorageWithdrawalBlocker | null;
    remaining: OverseasStorageWithdrawalRemaining;
  }

  async function readState(userId: string): Promise<WithdrawalState> {
    try {
      const unsettledRefund = await deps.reader.hasUnsettledRefund(userId);
      const sub = await deps.reader.latestSubscription(userId);
      const credits = await deps.reader.creditBalances(userId);
      const now = clock();
      const tossPeriod = sub?.provider === "toss" && hasPeriodLeft(sub, now, TOSS_PAID_STATUSES);
      const applePeriod = sub?.provider === "apple" && hasPeriodLeft(sub, now, APPLE_PAID_STATUSES);
      const blocker: OverseasStorageWithdrawalBlocker | null = unsettledRefund
        ? "refund_in_progress"
        : tossPeriod
          ? "toss_paid_period"
          : applePeriod
            ? "apple_subscription"
            : credits.paid > 0
              ? "credits_remaining"
              : null;
      return {
        blocker,
        remaining: {
          paidCredits: credits.paid,
          bonusCredits: credits.bonus,
          basicPeriodEnd: (tossPeriod || applePeriod) && sub?.currentPeriodEnd ? sub.currentPeriodEnd.toISOString() : null,
        },
      };
    } catch (error) {
      console.error("[overseasStorageWithdrawal] 결제 상태 확인 실패", error instanceof Error ? error.message : "unknown");
      throw new AppError("internal_unavailable", UNAVAILABLE_MESSAGE, 503);
    }
  }

  return {
    async preview(userId) {
      const { blocker, remaining } = await readState(userId);
      return { allowed: blocker === null, blocker, message: WITHDRAWAL_MESSAGES[blocker ?? "allowed"], remaining };
    },

    async withdraw(userId, idempotencyKey) {
      const { blocker } = await readState(userId);
      if (blocker) {
        throw new AppError("withdrawal_blocked", WITHDRAWAL_MESSAGES[blocker], 409, { reason: blocker });
      }
      const document = findConsentDocument("overseas_transfer", OVERSEAS_TRANSFER_DOCUMENT_VERSION);
      const bundles: readonly OverseasTransferBundle[] = ["storage", "ai_processing"];
      const events: NewConsentEvent[] = bundles.map((bundle) => ({
        subjectUserId: userId,
        actorType: "self",
        consentType: "overseas_transfer",
        documentVersion: OVERSEAS_TRANSFER_DOCUMENT_VERSION,
        documentRef: document?.ref ?? null,
        scope: { bundle, source: "storage_withdrawal" },
        action: "withdraw",
        retentionClass: document?.retentionClass ?? "membership",
        idempotencyKey: storageWithdrawalIdempotencyKey(userId, idempotencyKey, bundle),
      }));
      // 기록이 먼저다 — 기록 없이 지우지 않는다. 테이블 없음(ConsentStoreUnavailableError)은 라우터가 503으로 바꾼다.
      // duplicate(같은 키 재시도)면 이미 남은 기록이므로 삭제만 다시 시도한다.
      await deps.consent.insertEvents(events);
      try {
        await deps.deleteUser(userId);
      } catch (error) {
        console.error("[overseasStorageWithdrawal] 계정 삭제 실패", error instanceof Error ? error.message : "unknown");
        throw new AppError("internal_error", "계정을 삭제하지 못했어요. 잠시 후 다시 시도해 주세요.", 500);
      }
    },
  };
}
