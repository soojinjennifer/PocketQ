import type {
  OverseasStorageWithdrawalBlocker,
  OverseasStorageWithdrawalNotice,
  OverseasStorageWithdrawalNoticeCode,
  OverseasStorageWithdrawalPreview,
  OverseasStorageWithdrawalRemaining,
} from "shared-types";
import { findConsentDocument, OVERSEAS_TRANSFER_DOCUMENT_VERSION, type OverseasTransferBundle } from "validation";
import type { AccountWithdrawalReader, WithdrawalSubscriptionSnapshot } from "../../infrastructure/persistence/accountWithdrawalRepository";
import type { ConsentRepository, NewConsentEvent } from "../../infrastructure/persistence/consentRepository";
import { AppError } from "../../shared/errors/AppError";

/**
 * 해외 서버 저장(국외 이전 storage) 동의 철회 = 계정 삭제(정책 2026-12 P1b).
 *
 * - preview: 막힘(아래 3종), 서버 문구, 막지 않는 안내(`notices`: 환불 진행·유상 크레딧), 삭제 전에 알려야 하는 남은 이용
 *   (`remaining`: 유상·무상 크레딧, Basic 기간 끝). 막혀 있으면 웹은 구독 관리 화면으로 안내한다.
 * - withdraw: 막힘을 **다시** 검사 → `consent_events`에 storage·ai_processing withdraw 두 행(한 번에, 멱등) → 계정 삭제(`auth.admin.deleteUser`).
 *   서버는 자동 해지·환불·빌링키 삭제를 하지 않는다(D-5). 삭제가 실패하면 500 — 같은 키로 다시 부르면 기록은 duplicate로 건너뛰고
 *   삭제만 다시 시도한다. 계정 삭제 뒤 결제·환불·크레딧 기록은 FK set null로 법정 보관되고, 진행 중인 환불은 정기 작업·관리자 환불이
 *   주문 id로 계속 처리한다(주문·구독 매퍼가 null user_id를 받는다).
 *
 * 오너 결정 2026-12-20(약관 v1.2 제11조 3항 "환불을 신청한 뒤 탈퇴할 수 있고, 환불을 받으려고 계정을 유지할 필요는 없다"):
 * 환불 진행·남은 크레딧은 막지 않고 안내만 한다. 막힘은 결제한 구독 기간(토스·App Store)과 처리 중인 첫 결제뿐이다.
 * 막힘 판정 순서: 첫 결제 처리 중 → 크레딧 충전 승인 중(C2 D-6) → 토스 이용 기간 → App Store 구독 기간.
 * 결제 상태를 읽지 못하면 지울 수 없다(되돌릴 수 없는 작업이라 fail-closed, 503).
 *
 * 문구는 초안이다(D-8, 오너·법률 검토 대기). 크레딧 환불 안내의 이메일은 개인정보처리방침 v1.1 11번(개인정보 보호책임자) 값이다.
 */

/** 개인정보처리방침 v1.1(`apps/web/public/privacy-v1.1.html`) 11번 개인정보 보호책임자 이메일. 방침이 바뀌면 함께 고친다. */
export const PRIVACY_OFFICER_EMAIL = "soojin.jennifer@gmail.com";

export const WITHDRAWAL_MESSAGES: Record<OverseasStorageWithdrawalBlocker | "allowed", string> = {
  toss_paid_period: "Basic 이용 기간이 남아 있어요. 구독 관리에서 해지·환불을 먼저 마친 뒤 다시 시도해 주세요.",
  apple_subscription: "App Store 구독 기간이 남아 있어요. App Store에서 구독을 해지하고 이용 기간이 끝난 뒤 다시 시도해 주세요.",
  payment_in_progress: "결제를 처리하고 있어요. 결제 결과가 나온 뒤 다시 시도해 주세요.",
  credit_payment_in_progress: "크레딧 충전 결제를 처리하고 있어요. 결제 결과가 나온 뒤 다시 시도해 주세요.",
  allowed: "해외 서버 저장 동의를 철회하면 계정과 학습 기록이 모두 삭제되고 되돌릴 수 없어요.",
};

export const WITHDRAWAL_NOTICE_MESSAGES: Record<OverseasStorageWithdrawalNoticeCode, string> = {
  refund_in_progress: "진행 중인 환불이 있어요. 계정을 삭제해도 환불은 계속 처리돼요.",
  paid_credits_remaining: `남은 유상 크레딧이 있어요. 계정을 삭제한 뒤에도 개인정보 보호책임자 이메일(${PRIVACY_OFFICER_EMAIL})로 환불을 요청할 수 있어요.`,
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
    notices: OverseasStorageWithdrawalNotice[];
    remaining: OverseasStorageWithdrawalRemaining;
  }

  async function readState(userId: string): Promise<WithdrawalState> {
    try {
      const unsettledRefund = await deps.reader.hasUnsettledRefund(userId);
      const sub = await deps.reader.latestSubscription(userId);
      const inflightSubscriptionId = await deps.reader.inflightOrderSubscriptionId(userId);
      const credits = await deps.reader.creditBalances(userId);
      const creditInflight = await deps.reader.hasInflightCreditOrder(userId);
      const now = clock();
      const tossPeriod = sub?.provider === "toss" && hasPeriodLeft(sub, now, TOSS_PAID_STATUSES);
      const applePeriod = sub?.provider === "apple" && hasPeriodLeft(sub, now, APPLE_PAID_STATUSES);
      // QA LOW 1a: 첫 결제가 토스에서 처리 중이면(incomplete 구독 + 그 구독의 pending·unknown 주문) 결과가 나오기 전에 지우지 않는다.
      const firstPaymentInflight = sub?.status === "incomplete" && inflightSubscriptionId !== null && inflightSubscriptionId === sub.id;
      let blocker: OverseasStorageWithdrawalBlocker | null = null;
      if (firstPaymentInflight) blocker = "payment_in_progress";
      else if (creditInflight) blocker = "credit_payment_in_progress";
      else if (tossPeriod) blocker = "toss_paid_period";
      else if (applePeriod) blocker = "apple_subscription";
      const noticeCodes: OverseasStorageWithdrawalNoticeCode[] = [];
      if (unsettledRefund) noticeCodes.push("refund_in_progress");
      if (credits.paid > 0) noticeCodes.push("paid_credits_remaining");
      return {
        blocker,
        notices: noticeCodes.map((code) => ({ code, message: WITHDRAWAL_NOTICE_MESSAGES[code] })),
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
      const { blocker, notices, remaining } = await readState(userId);
      return { allowed: blocker === null, blocker, message: WITHDRAWAL_MESSAGES[blocker ?? "allowed"], notices, remaining };
    },

    async withdraw(userId, idempotencyKey) {
      const { blocker } = await readState(userId);
      if (blocker) {
        throw new AppError("withdrawal_blocked", WITHDRAWAL_MESSAGES[blocker], 409, { reason: blocker });
      }
      // 결제창만 열린 충전 주문(pending)은 탈퇴를 막지 않고 닫는다(2026-12-20 오너 결정). 그 사이 승인이 시작됐으면 다시 막는다.
      if (deps.reader.closePendingCreditOrders) {
        try {
          await deps.reader.closePendingCreditOrders(userId);
        } catch (error) {
          // 닫기 실패는 탈퇴를 막지 않는다: 탈퇴 뒤 주문의 user_id가 비어 confirm이 404가 되고, tick이 30분 뒤 expired로 닫는다.
          console.error("[overseasStorageWithdrawal] pending 충전 주문 닫기 실패", error instanceof Error ? error.message : "unknown");
        }
        // 승인 경합 재확인은 닫기 성공·실패와 상관없이 항상 한다. 읽지 못하면 지우지 않는다(fail-closed, 503).
        let inflight: boolean;
        try {
          inflight = await deps.reader.hasInflightCreditOrder(userId);
        } catch {
          throw new AppError("internal_unavailable", UNAVAILABLE_MESSAGE, 503);
        }
        if (inflight) {
          throw new AppError("withdrawal_blocked", WITHDRAWAL_MESSAGES.credit_payment_in_progress, 409, { reason: "credit_payment_in_progress" });
        }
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
