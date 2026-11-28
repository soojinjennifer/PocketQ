import type { BillingSubscriptionResponse } from "shared-types";
import {
  formatKstMonthDay,
  formatMonthDay,
  formatYmd,
} from "../../shared/lib/format/billingFormat";
import type { InfoRowItem } from "../../shared/ui/info-row/InfoRows";
import type { PaymentTableRow } from "../../shared/ui/payment-table/PaymentTable";
import { GUARDIAN_STATUS_LABEL } from "./guardianStatusLabel";
import { APPLE_RECEIPT_FOOTNOTE, toPaymentTableRows } from "./paymentRows";

/** 구독 관리 화면(`/billing/manage`) 상태. Figma 8A=toss_active, 8B=toss_cancel_scheduled, 8D=apple, 나머지는 8A 재사용(DN-7). */
export type ManageStatusKind =
  | "toss_active"
  | "toss_cancel_scheduled"
  | "toss_past_due"
  | "toss_ended"
  | "apple";

export type ManageButtonId = "changeCard" | "cancel" | "undoCancel" | "retry" | "resubscribe";

/** 초점 복귀 대상 — 버튼, 또는 돌려줄 버튼이 없을 때 플랜 카드 제목(`<h3 tabIndex=-1>`). */
export type ManageFocusTarget = ManageButtonId | "planTitle";

export interface ManageButton {
  id: ManageButtonId;
  label: string;
  variant: "pill-primary" | "pill-glass";
}

/** 플랜 카드 안내 상자. pastDue·ended는 문구 한 개, apple은 8D 고정 3문단. */
export type ManageNotice =
  | { kind: "pastDue" | "ended"; message: string }
  | { kind: "apple" };

export type ManageView =
  /** 구독 이력이 없거나 첫 결제 전(incomplete) — 구독 신청 화면이 맡는다(재결제 포함). */
  | { kind: "redirect"; to: "/billing/subscribe" }
  | {
      kind: "ready";
      status: ManageStatusKind;
      planRows: InfoRowItem[];
      notice: ManageNotice | null;
      buttons: ManageButton[];
      recentPayments: PaymentTableRow[];
      /** 결제내역 카드 아래 안내(Apple). */
      paymentsFootnote: string | null;
      /** 8C 해지 확인 문구의 "M월 D일"(서버 `currentPeriodLastDay`). 없으면 null. */
      cancelUntilLabel: string | null;
    };

/** L1 §4.1 "갱신 실패·만료" 문구(Figma 프레임 없음, DN-7). */
export const PAST_DUE_MESSAGE = "결제가 완료되지 않아 Basic 이용이 멈췄어요. 카드를 확인해 주세요.";

const BUTTON = {
  changeCard: { id: "changeCard", label: "카드 변경", variant: "pill-primary" },
  cancel: { id: "cancel", label: "구독 해지", variant: "pill-glass" },
  undoCancel: { id: "undoCancel", label: "구독 계속하기", variant: "pill-primary" },
  /** past_due — L1 §4.1 버튼 문구. 카드 변경(토스 창)부터 시작한다. */
  changeCardThenPay: { id: "changeCard", label: "카드 변경 후 결제하기", variant: "pill-primary" },
  /** past_due — 등록된 카드로 다시 결제(`POST /api/billing/retry`). 문구는 2단계 재결제와 같다(DN-12). */
  retry: { id: "retry", label: "결제 다시 시도", variant: "pill-glass" },
  /** 만료 — 새 카드 등록(구독 신청 흐름, DQ-3). */
  resubscribe: { id: "resubscribe", label: "카드 변경 후 결제하기", variant: "pill-primary" },
} as const satisfies Record<string, ManageButton>;

function statusKind(sub: BillingSubscriptionResponse): ManageStatusKind | null {
  if (sub.provider === "apple") return "apple";
  if (sub.provider !== "toss") return null;
  switch (sub.status) {
    case "active":
      return "toss_active";
    case "cancel_scheduled":
      return "toss_cancel_scheduled";
    case "past_due":
      return "toss_past_due";
    case "expired":
    case "refunded":
      return "toss_ended";
    case "incomplete":
    case null:
      return null;
  }
}

/** "신한 ****1234". 카드가 없거나 삭제됐으면 null(행 생략, DN-7). */
export function cardLabel(sub: BillingSubscriptionResponse): string | null {
  if (!sub.card || sub.cardStatus === "deleted") return null;
  const label = [sub.card.company, sub.card.numberMasked].filter(Boolean).join(" ");
  return label === "" ? null : label;
}

/** "완료 · 김*희 · 12월 30일" — 만 19세 미만(서버가 guardian을 줄 때)만. */
function guardianLabel(sub: BillingSubscriptionResponse): string | null {
  if (!sub.guardian) return null;
  return [
    GUARDIAN_STATUS_LABEL[sub.guardian.status],
    sub.guardian.nameMasked,
    sub.guardian.decidedAt ? formatKstMonthDay(sub.guardian.decidedAt) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function usableUntil(sub: BillingSubscriptionResponse): InfoRowItem | null {
  return sub.usableUntilDate
    ? { label: "이용 기간", value: `${formatMonthDay(sub.usableUntilDate)}까지 이용 가능` }
    : null;
}

function present<T>(value: T | null): value is T {
  return value !== null;
}

function planRows(kind: ManageStatusKind, sub: BillingSubscriptionResponse): InfoRowItem[] {
  const planName = sub.planName ?? "Basic";
  const card = cardLabel(sub);
  const cardRow = card ? { label: "등록 카드", value: card } : null;
  const guardian = guardianLabel(sub);
  const guardianRow = guardian ? { label: "보호자 동의", value: guardian } : null;

  switch (kind) {
    case "toss_active":
      return [
        { label: "현재 플랜", value: planName },
        sub.nextBillingDate ? { label: "다음 결제일", value: formatYmd(sub.nextBillingDate) } : null,
        cardRow,
        guardianRow,
      ].filter(present);
    case "toss_cancel_scheduled":
      return [{ label: "현재 플랜", value: `${planName}(해지 예약)` }, usableUntil(sub), cardRow, guardianRow].filter(present);
    case "toss_past_due":
      return [{ label: "현재 플랜", value: planName }, usableUntil(sub), cardRow, guardianRow].filter(present);
    case "toss_ended":
      return [{ label: "현재 플랜", value: "이용 종료" }, guardianRow].filter(present);
    case "apple":
      return [
        { label: "현재 플랜", value: `${planName} · App Store 결제` },
        sub.currentPeriodEnd
          ? { label: "다음 갱신 예정", value: formatKstMonthDay(sub.currentPeriodEnd) }
          : null,
        { label: "결제 수단", value: "App Store 결제" },
        guardianRow,
      ].filter(present);
  }
}

function buttons(kind: ManageStatusKind, sub: BillingSubscriptionResponse): ManageButton[] {
  const { actions } = sub;
  switch (kind) {
    case "toss_active":
      return [actions.changeCard ? BUTTON.changeCard : null, actions.cancel ? BUTTON.cancel : null].filter(present);
    case "toss_cancel_scheduled":
      return actions.undoCancel ? [BUTTON.undoCancel] : [];
    case "toss_past_due":
      return [
        actions.changeCard ? BUTTON.changeCardThenPay : null,
        actions.retry ? BUTTON.retry : null,
        actions.cancel ? BUTTON.cancel : null,
      ].filter(present);
    case "toss_ended":
      return [BUTTON.resubscribe];
    // 웹은 "App Store에서 구독 관리" 버튼을 그리지 않는다(메모 `492:518`, L1 §4.4).
    case "apple":
      return [];
  }
}

function notice(kind: ManageStatusKind, sub: BillingSubscriptionResponse): ManageNotice | null {
  switch (kind) {
    case "toss_past_due":
      // 서버 문구가 있으면 서버 문구(기간 끝 날짜 포함) 우선, 없으면 L1 §4.1 문구.
      return { kind: "pastDue", message: sub.notice ?? PAST_DUE_MESSAGE };
    case "toss_ended":
      // 만료는 L1 §4.1 "갱신 실패·만료" 문구. 환불은 L1 문구가 없어 결제 실패 문구를 쓰지 않는다 — 서버 문구가 있을 때만(오너 확인, DN-21).
      if (sub.status === "refunded") return sub.notice ? { kind: "ended", message: sub.notice } : null;
      return { kind: "ended", message: PAST_DUE_MESSAGE };
    case "apple":
      return { kind: "apple" };
    case "toss_active":
    case "toss_cancel_scheduled":
      return null;
  }
}

/**
 * 구독 관리 화면 뷰 모델(순수 함수). 표시 여부는 서버 `actions`가 정하고, 날짜는 서버 값의 형식만 바꾼다(L1 §4.1 "화면은 날짜를 계산하지 않는다").
 * 8A 최근 결제는 서버가 준 만큼(Figma 1건, DN-5)만 그린다.
 */
export function deriveManageView(sub: BillingSubscriptionResponse): ManageView {
  const kind = statusKind(sub);
  if (kind === null) return { kind: "redirect", to: "/billing/subscribe" };
  return {
    kind: "ready",
    status: kind,
    planRows: planRows(kind, sub),
    notice: notice(kind, sub),
    buttons: buttons(kind, sub),
    recentPayments: toPaymentTableRows(sub.recentPayments.slice(0, 1)),
    paymentsFootnote: kind === "apple" ? APPLE_RECEIPT_FOOTNOTE : null,
    cancelUntilLabel: sub.currentPeriodLastDay ? formatMonthDay(sub.currentPeriodLastDay) : null,
  };
}
