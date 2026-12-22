import type { BillingExpiredReason, BillingNoticeKind, BillingProvider, EntitlementState, SubscriptionStatus } from "shared-types";
import type { BillingSettings } from "./billingSettings";
import { formatKstHourMinute, formatKstMonthDay, isKstMidnight, kstDayNumber } from "./kstTime";

/**
 * 이용 권한 판정과 화면 안내 문구 — 순수 함수만 둔다(DB·시계 없음). L1_BILLING §3.2·§3.4·§4.1.
 * 이용 기간 경계는 반열린 구간 `[start, end)`: end 정각에는 이미 끝났다.
 */

export interface SubscriptionSnapshot {
  provider: BillingProvider;
  status: SubscriptionStatus;
  currentPeriodEnd: Date | null;
}

export interface EntitlementInput {
  now: Date;
  settings: BillingSettings;
  /** profiles.trial_ends_at(없으면 가입 시각으로 계산한 값). 알 수 없으면 null. */
  trialEndsAt: Date | null;
  subscriptions: readonly SubscriptionSnapshot[];
  /**
   * 선불 크레딧(C1). 크레딧 스위치가 꺼져 있거나 잔액을 읽지 않았으면 생략·null — 이때 판정은 기존(basic_active → open_promo →
   * trial → expired)과 같다.
   */
  credit?: CreditSnapshot | null;
}

/** 판정에 쓰는 크레딧 값. */
export interface CreditSnapshot {
  /** 지금 쓸 수 있는 잔액(예약 중 제외). */
  balance: number;
  /** 문제 1개당 차감액. 잔액이 이 값 이상이어야 credit이다. */
  creditsPerProblem: number;
}

export interface EntitlementDecision {
  state: EntitlementState;
  canUseAi: boolean;
  /** max(체험 종료, 무료 운영 종료). 체험 종료를 모르면 null. */
  freeAccessEnd: Date | null;
  /** basic_active를 만든 구독. 아니면 null. */
  activeSubscription: SubscriptionSnapshot | null;
}

/** Basic 권한을 주는 상태. incomplete·expired·refunded는 기간이 남아 있어도 권한이 없다. */
const ENTITLING_STATUSES: ReadonlySet<SubscriptionStatus> = new Set(["active", "cancel_scheduled", "past_due"]);

/** 무료 운영 판정(우선순위 2): 유료 전환 스위치가 꺼져 있거나 `[start, end)` 안이다. 사용자 데이터가 필요 없다. */
export function isOpenPromo(now: Date, settings: BillingSettings): boolean {
  if (!settings.paidModeEnabled) return true;
  const t = now.getTime();
  return settings.openPromoStartAt.getTime() <= t && t < settings.openPromoEndAt.getTime();
}

export function computeFreeAccessEnd(trialEndsAt: Date | null, settings: BillingSettings): Date | null {
  if (!trialEndsAt) return null;
  return trialEndsAt.getTime() > settings.openPromoEndAt.getTime() ? trialEndsAt : settings.openPromoEndAt;
}

function findEntitlingSubscription(now: Date, subscriptions: readonly SubscriptionSnapshot[]): SubscriptionSnapshot | null {
  let best: SubscriptionSnapshot | null = null;
  for (const subscription of subscriptions) {
    const end = subscription.currentPeriodEnd;
    if (!ENTITLING_STATUSES.has(subscription.status) || !end || now.getTime() >= end.getTime()) continue;
    if (!best?.currentPeriodEnd || end.getTime() > best.currentPeriodEnd.getTime()) best = subscription;
  }
  return best;
}

/**
 * L1 §3.4 우선순위: basic_active → open_promo → trial → credit → expired. 결제사(toss/apple)를 보지 않는다.
 * credit(C1): 구독·무료 운영·체험이 아닐 때만 — 그동안 크레딧은 차감하지 않고 보존한다(계획 §3.3).
 */
export function decideEntitlement({ now, settings, trialEndsAt, subscriptions, credit }: EntitlementInput): EntitlementDecision {
  const freeAccessEnd = computeFreeAccessEnd(trialEndsAt, settings);
  const activeSubscription = findEntitlingSubscription(now, subscriptions);
  if (activeSubscription) return { state: "basic_active", canUseAi: true, freeAccessEnd, activeSubscription };
  if (isOpenPromo(now, settings)) return { state: "open_promo", canUseAi: true, freeAccessEnd, activeSubscription: null };
  if (trialEndsAt && now.getTime() < trialEndsAt.getTime()) {
    return { state: "trial", canUseAi: true, freeAccessEnd, activeSubscription: null };
  }
  if (credit && credit.balance >= credit.creditsPerProblem) {
    return { state: "credit", canUseAi: true, freeAccessEnd, activeSubscription: null };
  }
  return { state: "expired", canUseAi: false, freeAccessEnd, activeSubscription: null };
}

/**
 * 사유를 정할 때 보는 마지막 유료 구독(V-5). status in (active·cancel_scheduled·past_due·expired·refunded) 중
 * current_period_end가 가장 늦은 1행. 해지 출처(cancel_source)는 문자열 그대로 둔다(있는지만 본다).
 */
export interface LastPaidSubscriptionSnapshot {
  provider: BillingProvider;
  status: SubscriptionStatus;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  cancelSource: string | null;
  lastRenewalFailedAt: Date | null;
  refundedAt: Date | null;
  /** Apple 자동 갱신 켬/끔. 토스·모름은 null. */
  appleAutoRenew: boolean | null;
}

/**
 * expired 사유(V-5, 오너 결정 D-3). 판정(`decideEntitlement`)과 별개인 순수 함수 — 이미 expired로 판정된 뒤에만 부른다.
 * 1. 결제 이력 없음 → trial_ended
 * 2. 무료 이용 종료(freeAccessEnd)가 구독 종료 시각(환불이면 refundedAt ?? currentPeriodEnd)보다 늦음 → trial_ended
 * 3. refunded → refunded
 * 4. 해지 출처가 있거나 cancel_scheduled → canceled
 * 5. 토스: past_due 또는 이번 기간 안 갱신 실패(lastRenewalFailedAt ≥ currentPeriodStart) → payment_failed
 *    Apple: past_due 또는 expired인데 자동 갱신이 꺼지지 않음 → payment_failed, 자동 갱신 꺼짐 → canceled
 * 6. 그 밖 → ended
 */
export function decideExpiredReason(input: {
  freeAccessEnd: Date | null;
  last: LastPaidSubscriptionSnapshot | null;
  /**
   * 크레딧 스위치가 켜져 있고 크레딧 계정이 있는데(한 번이라도 지급받음) 잔액이 문제당 차감액보다 적다(C1, DC-5).
   * 우선순위(오너 결정 Q35, 2026-12-17): 구독 결제 실패(payment_failed — 토스 past_due·이번 기간 갱신 실패, Apple past_due·
   * 결제 실패로 만료)가 먼저다. 그 밖(결제 이력 없음·체험 종료·해지·정상 종료·환불)이면 credits_exhausted.
   */
  creditsExhausted?: boolean;
}): BillingExpiredReason {
  const reason = decideSubscriptionExpiredReason(input.freeAccessEnd, input.last);
  if (input.creditsExhausted && reason !== "payment_failed") return "credits_exhausted";
  return reason;
}

/** 구독 이력만으로 정한 expired 사유(V-5 규칙 1~6). */
function decideSubscriptionExpiredReason(freeAccessEnd: Date | null, last: LastPaidSubscriptionSnapshot | null): BillingExpiredReason {
  if (!last) return "trial_ended";
  const subscriptionEnd = last.status === "refunded" ? (last.refundedAt ?? last.currentPeriodEnd) : last.currentPeriodEnd;
  if (freeAccessEnd && subscriptionEnd && freeAccessEnd.getTime() > subscriptionEnd.getTime()) return "trial_ended";
  if (last.status === "refunded") return "refunded";
  if (last.cancelSource !== null || last.status === "cancel_scheduled") return "canceled";
  if (last.provider === "toss") {
    if (last.status === "past_due") return "payment_failed";
    if (
      last.lastRenewalFailedAt &&
      last.currentPeriodStart &&
      last.lastRenewalFailedAt.getTime() >= last.currentPeriodStart.getTime()
    ) {
      return "payment_failed";
    }
    return "ended";
  }
  if (last.status === "past_due") return "payment_failed";
  if (last.status === "expired" && last.appleAutoRenew !== false) return "payment_failed";
  if (last.appleAutoRenew === false) return "canceled";
  return "ended";
}

/** 사유별 종료 문구(V-5 오너 결정, L1 §4.1). 402 message·`/status` notice·구독 관리 notice가 같은 값을 쓴다. */
export const EXPIRED_MESSAGES: Readonly<Record<BillingExpiredReason, string>> = {
  trial_ended: "무료 체험이 종료되었어요. Basic으로 학습을 이어가세요.",
  payment_failed: "결제가 완료되지 않아 Basic 이용이 멈췄어요. 카드를 확인해 주세요.",
  canceled: "Basic 구독 기간이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요.",
  refunded: "환불이 처리되어 Basic 이용이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요.",
  ended: "Basic 구독 기간이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요.",
  // C1(DC-5). 최종 문구는 L1 개정·Figma(BILL-12D)에서 확정한다.
  credits_exhausted: "크레딧이 부족해요. 충전하거나 Basic을 구독하면 학습을 이어갈 수 있어요.",
};

/** Apple 결제 실패 문구(카드가 없다 — 토스 문구 대신). */
export const APPLE_PAYMENT_FAILED_MESSAGE = "App Store 결제가 완료되지 않아 Basic 이용이 멈췄어요. 결제 수단을 확인해 주세요.";

/** 사유 + 결제사 → 문구. Apple payment_failed만 Apple 문구, 나머지는 결제사와 무관하다. */
export function expiredMessageFor(reason: BillingExpiredReason, provider: BillingProvider | null): string {
  if (reason === "payment_failed" && provider === "apple") return APPLE_PAYMENT_FAILED_MESSAGE;
  return EXPIRED_MESSAGES[reason];
}

/** 무료 이용 종료 안내 문구(호환용 — trial_ended 문구와 같다). */
export const EXPIRED_NOTICE_MESSAGE = EXPIRED_MESSAGES.trial_ended;

/** expired 사유와 그 사유를 만든 구독의 결제사(없으면 null). */
export interface ExpiredDetail {
  reason: BillingExpiredReason;
  provider: BillingProvider | null;
}

export interface BillingNotice {
  kind: BillingNoticeKind;
  message: string;
}

/** "오늘 15:00" / "내일 자정" 등의 시각 부분. 종료가 KST 00:00 정각이면 "자정". */
function endTimeLabel(end: Date): string {
  return isKstMidnight(end) ? "자정" : formatKstHourMinute(end);
}

/**
 * 화면 안내 문구(L1 §4.1 + 오너 결정 O9).
 * - basic_active → 없음
 * - expired → 사유별 종료 문구(V-5, `expiredMessageFor`). 사유가 없으면 trial_ended 문구
 * - 유료 전환 스위치가 꺼져 있으면 → 없음(판매 시작일이 정해지지 않아 무료 이용이 끝나는 날도 없다, 2026-12-23)
 * - 무료 이용 종료를 만든 쪽의 문구: 무료 운영 종료가 같거나 더 늦으면 무료 운영 문구, 체험 종료가 더 늦으면 체험 문구
 *   - 무료 운영: "오픈 기념 무료 이용 중 · {M}월 {D}일까지"(open_promo_end − 1ms의 KST 날짜)
 *   - 체험: D = KST날짜(free_access_end − 1ms) − KST날짜(now). 0 "오늘 {T}에 끝나요", 1 "내일 {T}에 끝나요", ≥2 "D일 남았어요"
 */
export function buildBillingNotice(input: {
  now: Date;
  settings: BillingSettings;
  decision: EntitlementDecision;
  trialEndsAt: Date | null;
  /** expired 사유(V-5). 없으면 trial_ended 문구. kind는 사유와 무관하게 "expired"다. */
  expired?: ExpiredDetail | null;
}): BillingNotice | null {
  const { now, settings, decision, trialEndsAt, expired } = input;
  // credit(C1): 안내 배너 종류가 없다 — 잔액 표시는 `GET /api/billing/credits`(C4 화면)가 한다.
  if (decision.state === "basic_active" || decision.state === "credit") return null;
  if (decision.state === "expired") {
    return { kind: "expired", message: expired ? expiredMessageFor(expired.reason, expired.provider) : EXPIRED_NOTICE_MESSAGE };
  }

  if (!settings.paidModeEnabled) return null;

  const promoEnd = settings.openPromoEndAt;
  const promoOver = now.getTime() >= promoEnd.getTime();

  // 체험 종료가 무료 운영 종료보다 늦지 않으면(같으면 무료 운영 — O9 ①) 무료 운영 문구.
  if (trialEndsAt === null || trialEndsAt.getTime() <= promoEnd.getTime()) {
    if (promoOver) return null;
    return {
      kind: "open_promo",
      message: `오픈 기념 무료 이용 중 · ${formatKstMonthDay(new Date(promoEnd.getTime() - 1))}까지`,
    };
  }

  const end = trialEndsAt;
  const days = kstDayNumber(new Date(end.getTime() - 1)) - kstDayNumber(now);
  if (days >= 2) return { kind: "trial", message: `무료 체험이 ${days}일 남았어요` };
  const when = days === 1 ? "내일" : "오늘";
  return { kind: "trial", message: `무료 체험이 ${when} ${endTimeLabel(end)}에 끝나요` };
}
