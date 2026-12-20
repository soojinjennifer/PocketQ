import type {
  BillingExpiredReason,
  BillingSubscriptionNoticeCode,
  BillingSubscriptionResponse,
  CancelSubscriptionResponse,
  GuardianConsentStatus,
  UndoCancelResponse,
} from "shared-types";
import type { BillingCheckoutRepository } from "../../infrastructure/persistence/billingCheckoutRepository";
import type { BillingOpsRepository, ManagedSubscription } from "../../infrastructure/persistence/billingOpsRepository";
import type { GuardianConsentRepository } from "../../infrastructure/persistence/guardianConsentRepository";
import { AppError } from "../../shared/errors/AppError";
import type { AuthenticatedUser } from "../../shared/types/auth-user";
import type { CheckoutAvailability, CheckoutConfigResult } from "./checkoutAvailability";
import { decideExpiredReason, expiredMessageFor } from "./entitlement";
import type { ExpiryService } from "./expiryService";
import { formatKstMonthDay } from "./kstTime";
import { maskName } from "./maskers";
import type { MinorPaymentPolicy } from "./minorPaymentPolicy";
import type { PaymentHistoryService } from "./paymentHistoryService";
import type { RenewalService } from "./renewalService";
import { kstDateOf, lastDayOf } from "./renewalRules";

/**
 * 구독 관리(8A/8B/8C, 계획 §2.4·DQ-9)·해지(DQ-5: past_due도 허용)·해지 취소(G11 보호자 동의 재확인, due_now 즉시 갱신).
 * 결제(checkout) 스위치와 무관하게 동작한다 — 긴급 닫힘 중에도 해지·내역 조회는 사용자 권리다(위험 R8).
 * 날짜는 모두 서버가 KST로 계산한다(DN-3). currentPeriodLastDay·usableUntilDate는 마지막 이용일(포함)이다.
 */

/** 8A 최근 결제 표시 건수(Figma 8A History Card 1행, design 사전 검토 F3-d·DN-5). */
export const RECENT_PAYMENTS_COUNT = 1;
const PLAN_ID = "basic_monthly";
/** 관리자 해지 예약(환불 처리) 구독의 해지 취소 거절 문구(3-3 D4). */
const NOT_UNDOABLE_MESSAGE = "환불 처리로 해지된 구독이라 해지를 취소할 수 없어요. 이용 기간이 끝난 뒤 다시 구독해 주세요.";

export interface SubscriptionManagementDeps {
  repo: BillingCheckoutRepository;
  ops: BillingOpsRepository;
  guardianRepo: GuardianConsentRepository;
  history: PaymentHistoryService;
  expiry: ExpiryService;
  renewal: RenewalService;
  availability: CheckoutAvailability;
  /** 카드 변경에 필요한 env(토스 키·암호화 키) 판정. DB 결제 열림과 무관(계획 §2.4). */
  config: CheckoutConfigResult;
  clock: () => Date;
  /** env USER_IMMEDIATE_REFUND_ENABLED(정책 2026-12 P1). true일 때만 `actions.cancelImmediate`가 열린다. */
  immediateRefundEnabled?: boolean;
  /** 만 19세 미만 Basic 결제 열림 정책. 닫혀 있으면 `actions.requestGuardian`이 false다(약관 v1.2 제6조의8 제2항). */
  minorPayment: MinorPaymentPolicy;
}

export interface SubscriptionManagementService {
  get(user: AuthenticatedUser): Promise<BillingSubscriptionResponse>;
  cancel(user: AuthenticatedUser): Promise<CancelSubscriptionResponse>;
  undoCancel(user: AuthenticatedUser): Promise<UndoCancelResponse>;
}

function monthDayOfLastDay(periodEnd: Date): string {
  return formatKstMonthDay(new Date(periodEnd.getTime() - 1));
}

/**
 * 끝난 구독(expired·refunded)의 만료 사유(V-5b). 402·`/status` 배너와 같은 판정(`decideExpiredReason`)을 쓴다.
 * 이 화면은 구독 자체를 설명하므로 체험 비교(freeAccessEnd)는 하지 않는다 — trial_ended가 나오지 않는다. 끝나지 않은 구독은 null.
 */
function endedSubscriptionReason(sub: ManagedSubscription): BillingExpiredReason | null {
  if (sub.status !== "expired" && sub.status !== "refunded") return null;
  return decideExpiredReason({
    freeAccessEnd: null,
    last: {
      provider: sub.provider,
      status: sub.status,
      currentPeriodStart: sub.currentPeriodStart,
      currentPeriodEnd: sub.currentPeriodEnd,
      cancelSource: sub.cancelSource,
      lastRenewalFailedAt: sub.lastRenewalFailedAt,
      refundedAt: null,
      appleAutoRenew: sub.appleAutoRenew,
    },
  });
}

/**
 * 끝난 구독(expired·refunded)의 사유별 안내(V-5b). 402·`/status` 배너와 같은 문구(`expiredMessageFor`)를 쓴다.
 * 토스는 모든 사유, Apple은 결제 실패(`APPLE_PAYMENT_FAILED_MESSAGE`)일 때만 안내한다 — Apple 해지·환불·종료는 기존대로 안내 없음(3A A6, 2026-11-29 오너 결정).
 */
export function endedSubscriptionNotice(sub: ManagedSubscription): string | null {
  const reason = endedSubscriptionReason(sub);
  if (reason === null) return null;
  if (sub.provider === "apple" && reason !== "payment_failed") return null;
  return expiredMessageFor(reason, sub.provider);
}

/** 서버 안내 코드(3-2 W1 `card_deleted`, 2026-11-29 `apple_payment_failed`). 문구는 `notice`, 코드는 웹 분기용. */
function subscriptionNoticeCode(sub: ManagedSubscription, cardDeleted: boolean): BillingSubscriptionNoticeCode | null {
  if (cardDeleted) return "card_deleted";
  if (sub.provider === "apple" && endedSubscriptionReason(sub) === "payment_failed") return "apple_payment_failed";
  return null;
}

function cancelMessage(periodEnd: Date): string {
  return `${monthDayOfLastDay(periodEnd)}까지 이용할 수 있고, 이후 결제는 진행되지 않아요.`;
}

export function createSubscriptionManagementService(deps: SubscriptionManagementDeps): SubscriptionManagementService {
  const { repo, ops, guardianRepo, history, expiry, renewal, availability, config, clock } = deps;

  async function lazyExpire(userId: string): Promise<void> {
    try {
      await expiry.expireForUser(userId);
    } catch (error) {
      console.error("[billing-manage] 지연 만료 처리 실패 — 요청은 계속합니다", error instanceof Error ? error.message : "unknown");
    }
  }

  async function checkoutOpen(): Promise<boolean> {
    try {
      return (await availability.check()).open;
    } catch {
      return false;
    }
  }

  async function guardianSummary(userId: string): Promise<BillingSubscriptionResponse["guardian"]> {
    const profile = await repo.getProfile(userId);
    if (profile?.ageDeclaration !== "minor_under_19") return null;
    const latest = await guardianRepo.getLatest(userId);
    if (!latest) return { status: "none", decidedAt: null, nameMasked: null };
    const status: GuardianConsentStatus = latest.status;
    return { status, decidedAt: latest.decidedAt ? latest.decidedAt.toISOString() : null, nameMasked: maskName(latest.guardianName) };
  }

  function emptyView(recentPayments: BillingSubscriptionResponse["recentPayments"], guardian: BillingSubscriptionResponse["guardian"]): BillingSubscriptionResponse {
    return {
      provider: null,
      status: null,
      planName: null,
      amount: null,
      currentPeriodEnd: null,
      currentPeriodLastDay: null,
      nextBillingDate: null,
      usableUntilDate: null,
      cancelScheduled: false,
      canUndoCancel: false,
      card: null,
      cardStatus: null,
      pastDue: null,
      guardian,
      actions: { cancel: false, undoCancel: false, changeCard: false, retry: false, manageInAppStore: false, cancelImmediate: false, requestGuardian: false },
      notice: null,
      recentPayments,
    };
  }

  async function view(user: AuthenticatedUser, sub: ManagedSubscription): Promise<BillingSubscriptionResponse> {
    const now = clock();
    const [plan, method, recentPayments, guardian] = await Promise.all([
      repo.getPlan(sub.planId || PLAN_ID),
      sub.billingMethodId ? repo.getBillingMethod(sub.billingMethodId) : Promise.resolve(null),
      history.recent(user.id, RECENT_PAYMENTS_COUNT),
      guardianSummary(user.id),
    ]);
    const end = sub.currentPeriodEnd;
    const inPeriod = end !== null && now.getTime() < end.getTime();
    const isToss = sub.provider === "toss";
    const lastDay = end ? lastDayOf(end) : null;
    const cancelScheduled = sub.status === "cancel_scheduled";
    const pastDue = sub.status === "past_due";
    // 3-3 D4: 관리자 해지 예약(환불 keep_until_period_end, cancel_source admin)은 사용자가 되돌릴 수 없다.
    const canUndoCancel = isToss && cancelScheduled && inPeriod && sub.cancelSource !== "admin";
    const tossOpen = isToss && inPeriod && (sub.status === "active" || cancelScheduled || pastDue);

    const isApple = sub.provider === "apple";
    const appleOpen = isApple && (sub.status === "active" || cancelScheduled || pastDue);
    let notice: string | null = null;
    if (isApple) {
      // 3A(A6): Apple 상태별 안내. 끝난 구독은 결제 실패 만료만 402·배너와 같은 문구(2026-11-29 오너 결정), 해지·환불 만료는 안내 없음(기존 유지).
      if (pastDue) notice = "App Store에서 결제 수단을 확인하거나 구독을 해지해 주세요.";
      else if (appleOpen) notice = "App Store에서 결제한 구독이에요. 결제 수단 변경·해지는 App Store에서 할 수 있어요.";
      else notice = endedSubscriptionNotice(sub);
    } else if (sub.status === "expired" || sub.status === "refunded") {
      // V-5b: 토스 끝난 구독은 사유별 문구(이전: 웹이 해지·만료에도 결제 실패 문구를 썼다).
      notice = endedSubscriptionNotice(sub);
    } else if (cancelScheduled && end && inPeriod) notice = cancelMessage(end);
    else if (pastDue && end && inPeriod) notice = `결제가 완료되지 않았어요. 카드를 확인하거나 변경해 주세요. ${monthDayOfLastDay(end)}까지 이용할 수 있어요.`;

    return {
      provider: sub.provider,
      status: sub.status,
      planName: plan?.name ?? null,
      amount: plan?.amount ?? null,
      currentPeriodEnd: end ? end.toISOString() : null,
      currentPeriodLastDay: lastDay,
      // Apple(3A A6): 자동 갱신이 켜진 active일 때만 다음 갱신 예정일 = 이용 기간 끝(expiresDate)의 KST 날짜. 웹은 날짜를 계산하지 않는다.
      nextBillingDate:
        isToss && sub.status === "active" && inPeriod
          ? sub.nextBillingAt
            ? kstDateOf(sub.nextBillingAt)
            : lastDay
          : isApple && sub.status === "active" && sub.appleAutoRenew !== false && inPeriod && end
            ? kstDateOf(end)
            : null,
      usableUntilDate: (cancelScheduled || pastDue) && inPeriod ? lastDay : null,
      cancelScheduled,
      canUndoCancel,
      card: isToss && method ? { company: method.cardCompany, numberMasked: method.cardNumberMasked } : null,
      cardStatus: isToss && method ? method.status : null,
      pastDue: pastDue
        ? { failedAt: sub.lastRenewalFailedAt ? sub.lastRenewalFailedAt.toISOString() : null, message: await ops.getLastFailedAttemptMessage(sub.id) }
        : null,
      guardian,
      actions: {
        cancel: isToss && inPeriod && (sub.status === "active" || pastDue),
        undoCancel: canUndoCancel,
        changeCard: tossOpen && config.ok,
        retry: isToss && pastDue && inPeriod && method?.status === "active" && (await checkoutOpen()),
        manageInAppStore: appleOpen,
        // 정책 2026-12 §2.1: 토스 구독의 결제한 기간 안(active·해지 예약·past_due)이면 즉시 중도해지·환불을 고를 수 있다.
        cancelImmediate: deps.immediateRefundEnabled === true && tossOpen,
        // 2026-12-20: 보호자 본인확인 절차 전에는 보호자 동의 요청을 보낼 수 없다(미성년 Apple 구독자 안내의 버튼).
        requestGuardian: appleOpen && deps.minorPayment.isMinorPaymentOpen(),
      },
      notice,
      // 3-2 W1: 토스 active·해지 예약 구독의 카드가 토스에서 삭제됨(BILLING_DELETED). 문구는 웹(오너 확정, O-3)이 정한다 — 서버는 코드만.
      // 이때도 actions.changeCard는 tossOpen && config.ok로 열려 있다(오너 결정 B2).
      // 2026-11-29: Apple 결제 실패로 끝난 구독은 "apple_payment_failed"(웹이 Apple past_due와 같은 안내 + iPad 설정 경로를 그린다).
      noticeCode: subscriptionNoticeCode(sub, isToss && inPeriod && (sub.status === "active" || cancelScheduled) && method?.status === "deleted"),
      recentPayments,
    };
  }

  return {
    async get(user) {
      await lazyExpire(user.id);
      const sub = await ops.getLatestSubscription(user.id);
      if (!sub) {
        const [recentPayments, guardian] = await Promise.all([history.recent(user.id, RECENT_PAYMENTS_COUNT), guardianSummary(user.id)]);
        return emptyView(recentPayments, guardian);
      }
      return view(user, sub);
    },

    async cancel(user) {
      await lazyExpire(user.id);
      const result = await ops.cancelSubscription(user.id, clock());
      switch (result.outcome) {
        case "scheduled":
        case "already": {
          const end = result.currentPeriodEnd;
          if (!end) throw new AppError("not_cancellable", "지금은 해지할 수 없어요.", 409);
          return { status: "cancel_scheduled", usableUntilDate: lastDayOf(end), message: cancelMessage(end) };
        }
        case "not_found":
          throw new AppError("subscription_not_found", "이용 중인 구독이 없어요.", 404);
        case "managed_by_app_store":
          throw new AppError("managed_by_app_store", "App Store에서 결제한 구독은 App Store에서 해지할 수 있어요.", 409);
        case "not_cancellable":
          throw new AppError("not_cancellable", "지금은 해지할 수 없어요.", 409);
      }
    },

    async undoCancel(user) {
      // 3-3 D4: 관리자 해지 예약은 되돌릴 수 없다. RPC(마이그레이션 3-3)도 같은 규칙이지만, 마이그레이션 적용 전에도 막히도록 서버가 먼저 본다.
      // 기간이 끝난 경우는 RPC가 period_ended로 답하게 둔다(RPC와 같은 판정 순서).
      const now = clock();
      const current = await ops.getLatestSubscription(user.id);
      const end = current?.currentPeriodEnd ?? null;
      if (current && current.provider === "toss" && current.status === "cancel_scheduled" && current.cancelSource === "admin" && end && now.getTime() < end.getTime()) {
        throw new AppError("cancel_not_undoable", NOT_UNDOABLE_MESSAGE, 409);
      }
      const result = await ops.undoCancel(user.id, now);
      switch (result.outcome) {
        case "restored":
          break;
        case "not_found":
          throw new AppError("subscription_not_found", "이용 중인 구독이 없어요.", 404);
        case "managed_by_app_store":
          throw new AppError("managed_by_app_store", "App Store에서 결제한 구독은 App Store에서 관리할 수 있어요.", 409);
        case "cancel_not_scheduled":
          throw new AppError("cancel_not_scheduled", "해지 예약된 구독이 아니에요.", 409);
        case "period_ended":
          throw new AppError("period_ended", "이용 기간이 끝났어요. 구독을 새로 신청해 주세요.", 409);
        case "guardian_missing":
          throw new AppError("guardian_consent_required", "보호자 동의가 필요해요.", 403);
        case "not_undoable":
          throw new AppError("cancel_not_undoable", NOT_UNDOABLE_MESSAGE, 409);
      }
      let renewalAttempted = false;
      if (result.dueNow && result.subscriptionId) {
        // 결제 시각(결제일 03:00)이 이미 지났다 → tick 공백으로 갱신이 누락되지 않게 지금 1건 시도한다(같은 claim RPC, 멱등).
        const outcome = await renewal.renewSubscription(result.subscriptionId);
        renewalAttempted = outcome !== "skipped";
      }
      const sub = result.subscriptionId ? await ops.getSubscription(result.subscriptionId) : null;
      const status = sub?.status === "past_due" ? "past_due" : "active";
      const nextAt = sub?.nextBillingAt ?? result.nextBillingAt;
      return { status, nextBillingDate: status === "active" && nextAt ? kstDateOf(nextAt) : null, renewalAttempted };
    },
  };
}
