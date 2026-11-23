import type { BillingNoticeKind, BillingProvider, EntitlementState, SubscriptionStatus } from "shared-types";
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

/** L1 §3.4 우선순위: basic_active → open_promo → trial → expired. 결제사(toss/apple)를 보지 않는다. */
export function decideEntitlement({ now, settings, trialEndsAt, subscriptions }: EntitlementInput): EntitlementDecision {
  const freeAccessEnd = computeFreeAccessEnd(trialEndsAt, settings);
  const activeSubscription = findEntitlingSubscription(now, subscriptions);
  if (activeSubscription) return { state: "basic_active", canUseAi: true, freeAccessEnd, activeSubscription };
  if (isOpenPromo(now, settings)) return { state: "open_promo", canUseAi: true, freeAccessEnd, activeSubscription: null };
  if (trialEndsAt && now.getTime() < trialEndsAt.getTime()) {
    return { state: "trial", canUseAi: true, freeAccessEnd, activeSubscription: null };
  }
  return { state: "expired", canUseAi: false, freeAccessEnd, activeSubscription: null };
}

/** 무료 이용 종료 안내 문구(402 응답 메시지와 같다). */
export const EXPIRED_NOTICE_MESSAGE = "무료 체험이 종료되었어요. Basic으로 학습을 이어가세요.";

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
 * - expired → 종료 문구
 * - 유료 전환 스위치가 꺼져 있고 무료 운영 기간이 지났으면 → 없음(곧 끝날 것이 없다)
 * - 무료 이용 종료를 만든 쪽의 문구: 무료 운영 종료가 같거나 더 늦으면 무료 운영 문구, 체험 종료가 더 늦으면 체험 문구
 *   - 무료 운영: "오픈 기념 무료 이용 중 · {M}월 {D}일까지"(open_promo_end − 1ms의 KST 날짜)
 *   - 체험: D = KST날짜(free_access_end − 1ms) − KST날짜(now). 0 "오늘 {T}에 끝나요", 1 "내일 {T}에 끝나요", ≥2 "D일 남았어요"
 */
export function buildBillingNotice(input: {
  now: Date;
  settings: BillingSettings;
  decision: EntitlementDecision;
  trialEndsAt: Date | null;
}): BillingNotice | null {
  const { now, settings, decision, trialEndsAt } = input;
  if (decision.state === "basic_active") return null;
  if (decision.state === "expired") return { kind: "expired", message: EXPIRED_NOTICE_MESSAGE };

  const promoEnd = settings.openPromoEndAt;
  const promoOver = now.getTime() >= promoEnd.getTime();
  if (!settings.paidModeEnabled && promoOver) return null;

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
