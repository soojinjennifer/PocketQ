import type { BillingSubscriptionResponse } from "shared-types";
import { formatMonthDay, formatYmd, toDotDate } from "../../shared/lib/format/billingFormat";
import { APPLE_PAST_DUE_MESSAGE, appleUsableUntilLabel, cardLabel, isCardDeleted } from "./deriveManageView";

/** 설정 구독 섹션의 3-1·3A 표시(BILL-10C/10D/10E). 각 항목이 null이면 그 행을 그리지 않는다(2단계 표시 유지). */
export interface SettingsSubscriptionView {
  /** PlanSummary 덮어쓰기. null이면 2단계 `planLabel` + 서버 안내 문구. */
  summary: { plan: string; message: string | null } | null;
  /** "구독 신청 및 관리"(10C·10E) / "구독 관리"(10D·Apple 해지 예약) → `/billing/manage`. */
  manageRow: { label: string; value?: string } | null;
  /** "해지 취소"(10D, 값 "구독 계속하기") → `/billing/manage`. */
  undoRow: boolean;
  /** "결제 내역·청구서" → `/billing/payments`. */
  paymentsRow: boolean;
  /**
   * "결제 내역·청구서" 행 값 "다음 결제일 2026.12.01"(BILL-10C `507:3368`, 오너 2026-12-09 — DN-9 해제). 다음 결제가 실제로 예정된
   * 토스 active(카드 삭제 포함 — 요약도 같은 날짜를 보인다)에서만 서버 `nextBillingDate`로 채운다. 그 밖의 상태·값 없음·형식 오류는 null(값 없이).
   */
  paymentsValue: string | null;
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
  paymentsValue: null,
  cardChangeRow: null,
};

/** 결제 내역 행 값 — 서버 `nextBillingDate`의 형식만 바꾼다. 문자열 "YYYY-MM-DD"가 아니면 null. */
function nextBillingValue(nextBillingDate: unknown): string | null {
  const date = toDotDate(nextBillingDate);
  return date ? `다음 결제일 ${date}` : null;
}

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
      // 결제 실패(past_due)는 재시도 중이라 "다음 결제일"이 아니다(요약도 서버 안내 문구).
      paymentsValue: sub.status === "active" ? nextBillingValue(sub.nextBillingDate) : null,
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
      paymentsValue: null,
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
      paymentsValue: null,
      cardChangeRow: null,
    };
  }
  if (sub.provider === "apple" && sub.status === "cancel_scheduled") {
    return {
      summary: { plan: `${planName}(해지 예약) · App Store 결제`, message: appleUsableUntilLabel(sub) ?? sub.notice },
      manageRow: { label: "구독 관리" },
      undoRow: false,
      paymentsRow: true,
      paymentsValue: null,
      cardChangeRow: null,
    };
  }
  return { ...NONE, paymentsRow: hasHistory };
}
