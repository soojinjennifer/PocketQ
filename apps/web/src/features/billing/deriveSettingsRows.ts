import type { BillingStatusResponse, BillingSubscriptionResponse } from "shared-types";
import type { SettingsSubscriptionView } from "./deriveSettingsSubscription";
import { planLabel } from "./planLabel";

/** 설정 Plan Summary 상자 색(BILL-10A~E): basic = 구독 계열(10C/10D/10E), free = 무료 운영·체험(10A), ended = 이용 종료(10B). */
export type PlanSummaryTone = "basic" | "free" | "ended";

/**
 * 플랜 요약 상자 색 판정(순수 함수). 구독 요약(`deriveSettingsSubscription`의 summary — 토스·Apple 구독 중·해지 예약·결제 실패)이
 * 있으면 요약이 Basic 계열이라 basic, 없으면 이용 권한(`entitlement`)으로 고른다.
 */
export function planSummaryTone(status: BillingStatusResponse, managed: SettingsSubscriptionView): PlanSummaryTone {
  if (managed.summary) return "basic";
  switch (status.entitlement) {
    case "basic_active":
      return "basic";
    case "open_promo":
    case "trial":
      return "free";
    // 선불 크레딧(서버 C1, 스위치 off로 배포). 전용 색(BILL-10F)은 Figma·토큰 결정 전이라 C4에서 정한다 — 그 전까지 free 계열.
    case "credit":
      return "free";
    case "expired":
      return "ended";
  }
}

/** 10A/10B 첫 행. `to`가 없으면 누를 수 없는 정보 행이다. */
export interface SettingsEntryRow {
  label: string;
  value?: string;
  to?: string;
}

/** 구독 관리 대상이 아닌 상태(10A 무료 운영·체험 / 10B 이용 종료)의 설정 행 구성. */
export interface UnsubscribedSettingsRows {
  /** "구독 신청 및 관리"(10A) / "구독 신청"(10B). 구독 관리 행이 있거나 그릴 행이 없으면 null. */
  entryRow: SettingsEntryRow | null;
  /** 결제 내역이 없을 때 "결제 내역·청구서 · 없음" 정적 행(Figma 10A/10B). */
  paymentsNone: boolean;
  /** 바꿀 카드가 없을 때 "결제 카드 변경 · 없음" 정적 행(Figma 10A/10B). Apple 구독 이력이면 그리지 않는다(L1 §4.4, DA7-7). */
  cardChangeNone: boolean;
}

interface UnsubscribedRowsInput {
  status: BillingStatusResponse;
  managed: SettingsSubscriptionView;
  /** `GET /api/billing/subscription` 응답. 조회 전·실패면 null — 이력을 모르므로 "없음" 행을 그리지 않는다. */
  subscription: BillingSubscriptionResponse | null;
  /** 웹 구독 신청(토스)을 열 수 있는지(`checkoutAvailable`, Q-O1). */
  checkoutAvailable: boolean;
  /** 서버 플랜 안내(예: "Basic 월 27,000원"). 미리보기 조회 전이면 undefined. */
  planOffer: string | undefined;
}

const NO_ROWS: UnsubscribedSettingsRows = { entryRow: null, paymentsNone: false, cardChangeNone: false };

/**
 * 10A/10B 행 판정(순수 함수, 2026-12-08 오너 결정 — Figma 행 구성).
 * - 10A(open_promo·trial): "구독 신청 및 관리"(값 "<플랜> 이용 중") 항상 표시. 결제가 열려 있을 때만 구독 신청으로 이동하고,
 *   닫혀 있으면 정보 행이다(결제 닫힘에는 구독 신청 진입을 두지 않는다, Q-O1).
 * - 10B(expired): 결제가 열려 있으면 "구독 신청"(값 서버 플랜 안내) → 구독 신청. 닫혀 있으면 행 없음(Q-O1 유지).
 * - 결제 내역·결제 카드 변경: 이력·카드가 없으면 값 "없음"의 정적 행(이동 대상 근거 없음 — 누를 수 없다).
 * 구독 관리 행이 있는 상태(10C/10D/10E)와 Basic 권한은 이 판정을 쓰지 않는다(기존 행 그대로).
 */
export function deriveUnsubscribedSettingsRows({
  status,
  managed,
  subscription,
  checkoutAvailable,
  planOffer,
}: UnsubscribedRowsInput): UnsubscribedSettingsRows {
  if (managed.manageRow || status.entitlement === "basic_active") return NO_ROWS;

  const subscribeTo = checkoutAvailable ? "/billing/subscribe" : undefined;
  const entryRow: SettingsEntryRow | null =
    status.entitlement === "expired"
      ? checkoutAvailable
        ? { label: "구독 신청", value: planOffer, to: subscribeTo }
        : null
      : { label: "구독 신청 및 관리", value: `${planLabel(status)} 이용 중`, to: subscribeTo };

  if (!subscription) return { ...NO_ROWS, entryRow };
  return {
    entryRow,
    paymentsNone: !managed.paymentsRow,
    cardChangeNone: !managed.cardChangeRow && subscription.provider !== "apple",
  };
}
