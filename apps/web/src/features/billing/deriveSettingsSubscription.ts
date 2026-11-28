import type { BillingSubscriptionResponse } from "shared-types";
import { formatMonthDay, formatYmd } from "../../shared/lib/format/billingFormat";
import { APPLE_PAST_DUE_MESSAGE, appleUsableUntilLabel, cardLabel, isCardDeleted } from "./deriveManageView";

/** 설정 구독 섹션의 3-1·3A 표시(BILL-10C/10D/10E). 각 항목이 null이면 그 행을 그리지 않는다(2단계 표시 유지). */
export interface SettingsSubscriptionView {
  /** PlanSummary 덮어쓰기. null이면 2단계 `planLabel` + 서버 안내 문구. */
  summary: { plan: string; message: string | null } | null;
  /** "구독 신청 및 관리"(10C·10E) / "구독 관리"(10D·Apple 해지 예약) → `/billing/manage`. */
  manageRow: { label: string; value?: string } | null;
  /** "해지 취소"(10D, 값 "구독 계속하기") → `/billing/manage`. */
  undoRow: boolean;
  /** "결제 내역·청구서" → `/billing/payments`(값 없음, DN-9). */
  paymentsRow: boolean;
  /** "결제 카드 변경"(값 = 등록 카드) — 토스 카드 등록창을 바로 연다(DN-4). */
  cardChangeRow: { value?: string } | null;
}

/** 10C 요약 둘째 줄 — 토스 active + 카드 삭제(3-2 W1, 오너 확정 S-1). 날짜는 서버 `nextBillingDate`의 형식만 바꾼다. */
export function cardDeletedSummaryMessage(nextBillingDate: string | null): string {
  return nextBillingDate ? `${formatYmd(nextBillingDate)} 결제 전에 카드를 변경해 주세요` : "카드를 변경해 주세요";
}

const NONE: SettingsSubscriptionView = {
  summary: null,
  manageRow: null,
  undoRow: false,
  paymentsRow: false,
  cardChangeRow: null,
};

/**
 * 설정 행 판정(순수 함수, 서버 `GET /api/billing/subscription` 기준). 구독 이력(구독 또는 결제 내역)이 있으면 결제 열림과 무관하게
 * "결제 내역·청구서"를 노출한다(플랜 §5.1). 만료·첫 결제 전 구독은 2단계 "구독 신청" 행을 그대로 쓴다.
 */
export function deriveSettingsSubscription(sub: BillingSubscriptionResponse | null): SettingsSubscriptionView {
  if (!sub) return NONE;
  const hasHistory = sub.provider !== null || sub.recentPayments.length > 0;
  const planName = sub.planName ?? "Basic";
  const card = cardLabel(sub);
  const cardChangeRow = sub.actions.changeCard ? (card ? { value: card } : {}) : null;

  if (sub.provider === "toss" && (sub.status === "active" || sub.status === "past_due")) {
    return {
      summary: {
        plan: planName,
        message:
          sub.status !== "active"
            ? sub.notice
            : isCardDeleted(sub)
              ? cardDeletedSummaryMessage(sub.nextBillingDate)
              : sub.nextBillingDate
                ? `다음 결제일 ${formatYmd(sub.nextBillingDate)}`
                : sub.notice,
      },
      manageRow: { label: "구독 신청 및 관리", value: planName },
      undoRow: false,
      paymentsRow: true,
      cardChangeRow,
    };
  }
  if (sub.provider === "toss" && sub.status === "cancel_scheduled") {
    return {
      summary: {
        plan: `${planName}(해지 예약)`,
        message: sub.usableUntilDate ? `${formatMonthDay(sub.usableUntilDate)}까지 이용 가능` : sub.notice,
      },
      manageRow: { label: "구독 관리" },
      undoRow: sub.canUndoCancel,
      paymentsRow: true,
      cardChangeRow,
    };
  }
  // BILL-10E(`507:3667`, 3A W3). 결제 카드 변경 행은 그리지 않는다(L1 §4.4, DA7-7). 해지 취소 행도 Apple에는 없다.
  // 만료·환불은 아래 공통 분기(2단계 표시 + 이력이 있으면 결제 내역).
  if (sub.provider === "apple" && (sub.status === "active" || sub.status === "past_due")) {
    return {
      summary: {
        plan: `${planName} · App Store 결제`,
        message:
          sub.status === "active"
            ? sub.nextBillingDate
              ? `다음 갱신 예정 ${formatMonthDay(sub.nextBillingDate)}`
              : null
            : (sub.notice ?? APPLE_PAST_DUE_MESSAGE),
      },
      manageRow: { label: "구독 신청 및 관리", value: planName },
      undoRow: false,
      paymentsRow: true,
      cardChangeRow: null,
    };
  }
  if (sub.provider === "apple" && sub.status === "cancel_scheduled") {
    return {
      summary: { plan: `${planName}(해지 예약) · App Store 결제`, message: appleUsableUntilLabel(sub) ?? sub.notice },
      manageRow: { label: "구독 관리" },
      undoRow: false,
      paymentsRow: true,
      cardChangeRow: null,
    };
  }
  return { ...NONE, paymentsRow: hasHistory };
}
