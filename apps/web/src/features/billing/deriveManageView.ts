import type { BillingSubscriptionResponse, GuardianConsentStatus } from "shared-types";
import {
  formatKstMonthDayTime,
  formatMonthDay,
  formatYmd,
} from "../../shared/lib/format/billingFormat";
import type { InfoRowItem } from "../../shared/ui/info-row/InfoRows";
import type { PaymentTableRow } from "../../shared/ui/payment-table/PaymentTable";
import { guardianSummaryLabel } from "./guardianStatusLabel";
import { APPLE_RECEIPT_FOOTNOTE, toPaymentTableRows } from "./paymentRows";

/**
 * 구독 관리 화면(`/billing/manage`) 상태. Figma 8A=toss_active, 8B=toss_cancel_scheduled, 8D=apple_active, 나머지는 8A·8D 재사용(DN-7).
 * Apple 하위 상태(3A W1): 해지 예약·past_due·만료(expired·refunded)는 Figma 프레임이 없어 8D 틀에 행·안내만 바꾼다(design §3).
 */
export type ManageStatusKind =
  | "toss_active"
  | "toss_cancel_scheduled"
  | "toss_past_due"
  | "toss_ended"
  | "apple_active"
  | "apple_cancel_scheduled"
  | "apple_past_due"
  | "apple_ended";

export type ManageButtonId = "changeCard" | "cancel" | "undoCancel" | "retry" | "resubscribe" | "requestGuardian" | "cancelImmediate";

/** 초점 복귀 대상 — 버튼, 또는 돌려줄 버튼이 없을 때 플랜 카드 제목(`<h3 tabIndex=-1>`). */
export type ManageFocusTarget = ManageButtonId | "planTitle";

export interface ManageButton {
  id: ManageButtonId;
  label: string;
  variant: "pill-primary" | "pill-glass";
  /**
   * 요청 중(`disabled` + `aria-busy`)일 때 바꿔 보여 줄 라벨(3-2 D-3, 최대 120초 대기). 없으면 라벨을 그대로 둔다.
   * 구독 신청 화면 `RetryPaymentCard`의 "결제를 확인하고 있어요"와 같은 방식이다.
   */
  busyLabel?: string;
}

/**
 * 플랜 카드 안내 상자. pastDue·ended는 문구 한 개, apple은 8D 고정 3문단, applePastDue는 문구 + iPad 설정 경로(3A W1, Apple 결제 실패 만료도 같은 형태),
 * guardian은 미성년 Apple 구독자 보호자 동의 안내(3A W4, Apple 안내 상자 위에 따로 그린다).
 * cardDeleted는 토스 등록 카드가 삭제된 active·해지 예약 구독 안내(3-2 W1) — 웹 상수 문구, 서버 `notice`로 대체하지 않는다.
 */
export type ManageNotice =
  | { kind: "pastDue" | "ended" | "applePastDue" | "cardDeleted"; message: string }
  | { kind: "apple" };

/** 미성년 Apple 구독자 보호자 동의 안내(3A W4, design §5). 정적 문구 — 알림(aria-live)을 쓰지 않는다. */
export interface ManageGuardianNotice {
  kind: "guardian";
  message: string;
}

export type ManageView =
  /** 구독 이력이 없거나 첫 결제 전(incomplete) — 구독 신청 화면이 맡는다(재결제 포함). */
  | { kind: "redirect"; to: "/billing/subscribe" }
  | {
      kind: "ready";
      status: ManageStatusKind;
      planRows: InfoRowItem[];
      notice: ManageNotice | null;
      /** 보호자 동의 안내(미성년 Apple 구독자, 승인 전). 없으면 null. */
      guardianNotice: ManageGuardianNotice | null;
      buttons: ManageButton[];
      recentPayments: PaymentTableRow[];
      /** 결제내역 카드 아래 안내(Apple). */
      paymentsFootnote: string | null;
      /** 8C 해지 확인 문구의 "M월 D일"(서버 `currentPeriodLastDay`). 없으면 null. */
      cancelUntilLabel: string | null;
      /** 즉시 해지·환불을 고를 수 있는지(서버 `actions.cancelImmediate`, 정책 2026-12 P1). false면 기존 8C 해지 확인만. */
      immediateRefundAvailable: boolean;
    };

/** L1 §4.1 "갱신 실패·만료" 문구(Figma 프레임 없음, DN-7). */
export const PAST_DUE_MESSAGE = "결제가 완료되지 않아 Basic 이용이 멈췄어요. 카드를 확인해 주세요.";

/** 토스 active + 카드 삭제 안내(3-2 W1, 오너 확정 C-1). 날짜는 바로 위 "다음 결제일" 행에 있어 넣지 않는다. */
export const CARD_DELETED_MESSAGE = "등록한 카드를 더 이상 쓸 수 없어요. 다음 결제일 전에 카드를 변경해 주세요.";

/** 토스 해지 예약 + 카드 삭제 안내(3-2 W1, 오너 확정 B2·C-4). */
export const CARD_DELETED_CANCEL_SCHEDULED_MESSAGE =
  "등록한 카드를 더 이상 쓸 수 없어요. 구독을 계속하려면 먼저 카드를 변경해 주세요.";

/** 요청 중 라벨(3-2 D-3, 오너 확정). 재결제는 L1 §4.1 `:187` 문구를 쓴다. */
export const RETRY_BUSY_LABEL = "결제를 확인하고 있어요";
export const UNDO_CANCEL_BUSY_LABEL = "구독을 다시 시작하고 있어요";

/** Apple past_due 대체 문구(서버 `notice`가 없을 때, L1 §6A.4 `:526`, DA7-2). */
export const APPLE_PAST_DUE_MESSAGE = "App Store에서 결제 수단을 확인하거나 구독을 해지해 주세요.";

/**
 * 미성년 Apple 구독자 보호자 동의 안내(DA7-4 초안 — Q24 법률 검토 후 확정). `pending`은 L1 §4.5 문구에 안내 상자 본문 형식으로 마침표만 붙였다(R-1).
 * `requestable`이면 "보호자 동의 요청하기"(→ 구독 신청 화면의 5A/5B 흐름, DA7-5)를 함께 둔다.
 */
const GUARDIAN_NOTICE: Record<Exclude<GuardianConsentStatus, "approved">, { message: string; requestable: boolean }> = {
  none: { message: "보호자 동의가 필요해요. 보호자에게 동의를 요청해 주세요.", requestable: true },
  expired: { message: "보호자 동의가 필요해요. 보호자에게 동의를 요청해 주세요.", requestable: true },
  pending: { message: "보호자 동의를 기다리고 있어요.", requestable: true },
  declined: { message: "보호자가 동의하지 않았어요. 환불은 Apple에 요청할 수 있어요.", requestable: true },
  revoked: {
    message: "보호자가 동의를 철회했어요. 구독 해지는 iPad 설정 > Apple 계정 > 구독에서 할 수 있어요.",
    requestable: false,
  },
};

/** 보호자 본인확인 절차 전 동의 요청 불가 안내(2026-12-20). 문구 확정은 결정 필요(Figma 없음). */
export const GUARDIAN_REQUEST_UNAVAILABLE_MESSAGE = "보호자 동의가 필요해요. 보호자 본인확인 절차가 준비되면 동의를 요청할 수 있어요.";

const BUTTON = {
  changeCard: { id: "changeCard", label: "카드 변경", variant: "pill-primary" },
  cancel: { id: "cancel", label: "구독 해지", variant: "pill-glass" },
  undoCancel: { id: "undoCancel", label: "구독 계속하기", variant: "pill-primary", busyLabel: UNDO_CANCEL_BUSY_LABEL },
  /** 해지 예약 + 카드 삭제(3-2 B2) — Figma 8B에 없는 버튼(오너 승인). "구독 계속하기"(primary) 앞의 보조 버튼. */
  changeCardSecondary: { id: "changeCard", label: "카드 변경", variant: "pill-glass" },
  /** past_due — L1 §4.1 버튼 문구. 카드 변경(토스 창)부터 시작한다. */
  changeCardThenPay: { id: "changeCard", label: "카드 변경 후 결제하기", variant: "pill-primary" },
  /** past_due — 등록된 카드로 다시 결제(`POST /api/billing/retry`). 문구는 2단계 재결제와 같다(DN-12). */
  retry: { id: "retry", label: "결제 다시 시도", variant: "pill-glass", busyLabel: RETRY_BUSY_LABEL },
  /** 만료·환불 — 새 구독 흐름(구독 신청 화면, DQ-3). 문구는 L1 §4.1 `:191`(2026-11-29 오너 결정, D-6). */
  resubscribe: { id: "resubscribe", label: "구독 다시 시작하기", variant: "pill-primary" },
  /** Apple 만료·환불 — 토스와 같은 "구독 다시 시작하기"(2026-11-29 오너 결정으로 통일) → `/billing/subscribe`. */
  appleResubscribe: { id: "resubscribe", label: "구독 다시 시작하기", variant: "pill-primary" },
  /** 해지 예약 뒤 즉시 해지·환불(정책 2026-12 P1, Figma 프레임 없음 — 결정 필요). 보조 버튼. */
  cancelImmediate: { id: "cancelImmediate", label: "즉시 해지·환불", variant: "pill-glass" },
  /** 미성년 Apple 구독자 — L1 §4.2 문구, 구독 신청 화면의 보호자 단계로 이동(DA7-5). */
  requestGuardian: { id: "requestGuardian", label: "보호자 동의 요청하기", variant: "pill-primary" },
} as const satisfies Record<string, ManageButton>;

/**
 * 구독 결제 화면(BILL-3A/3B `501:7931`) 현재 플랜 카드의 버튼 — 8A와 같은 "카드 변경"(primary)·"구독 해지"(glass), Figma 왼→오.
 * 구독 전 사용자 화면이라 항상 비활성으로 그린다(Q-8 오너 결정 2026-12-08).
 */
export const SUBSCRIBE_PREVIEW_BUTTONS: readonly ManageButton[] = [BUTTON.changeCard, BUTTON.cancel];

function appleStatusKind(sub: BillingSubscriptionResponse): ManageStatusKind | null {
  switch (sub.status) {
    case "active":
      return "apple_active";
    case "cancel_scheduled":
      return "apple_cancel_scheduled";
    case "past_due":
      return "apple_past_due";
    case "expired":
    case "refunded":
      return "apple_ended";
    // Apple에는 incomplete가 없지만 안전하게 구독 신청 화면으로 보낸다.
    case "incomplete":
    case null:
      return null;
  }
}

function statusKind(sub: BillingSubscriptionResponse): ManageStatusKind | null {
  if (sub.provider === "apple") return appleStatusKind(sub);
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

/**
 * 토스 등록 카드가 삭제됐는지(3-2 W1). 서버 `noticeCode: "card_deleted"`(active·해지 예약, 이용 기간 안) 또는 `cardStatus: "deleted"`.
 * 구독 관리·설정 두 파생 함수가 함께 쓴다.
 */
export function isCardDeleted(sub: BillingSubscriptionResponse): boolean {
  return sub.noticeCode === "card_deleted" || sub.cardStatus === "deleted";
}

/** Apple 구독이 결제 실패로 끝났는지(서버 `noticeCode: "apple_payment_failed"`, 2026-11-29). 문자열 비교 대신 서버 코드로 판정한다. */
export function isApplePaymentFailedEnded(sub: BillingSubscriptionResponse): boolean {
  return sub.noticeCode === "apple_payment_failed";
}

/** "신한 ****1234". 카드가 없거나 삭제됐으면 null(행 생략, DN-7). */
export function cardLabel(sub: BillingSubscriptionResponse): string | null {
  if (!sub.card || isCardDeleted(sub)) return null;
  const label = [sub.card.company, sub.card.numberMasked].filter(Boolean).join(" ");
  return label === "" ? null : label;
}

/** "완료 · 김*희 · 12월 30일" — 만 19세 미만(서버가 guardian을 줄 때)만. */
function guardianLabel(sub: BillingSubscriptionResponse): string | null {
  return sub.guardian ? guardianSummaryLabel(sub.guardian) : null;
}

function usableUntil(sub: BillingSubscriptionResponse): InfoRowItem | null {
  return sub.usableUntilDate
    ? { label: "이용 기간", value: `${formatMonthDay(sub.usableUntilDate)}까지 이용 가능` }
    : null;
}

/**
 * Apple 해지 예약 이용 기간 "1월 30일 14:05까지 이용 가능"(L1 §4.4, DA7-1) — 서버 `currentPeriodEnd`(ISO)의 KST 형식만 바꾼다.
 * 설정 10E 요약 문구도 같은 값을 쓴다. 값이 없으면 null(행 생략).
 */
export function appleUsableUntilLabel(sub: BillingSubscriptionResponse): string | null {
  return sub.currentPeriodEnd ? `${formatKstMonthDayTime(sub.currentPeriodEnd)}까지 이용 가능` : null;
}

function present<T>(value: T | null): value is T {
  return value !== null;
}

const APPLE_PAYMENT_ROW: InfoRowItem = { label: "결제 수단", value: "App Store 결제" };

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
    case "apple_active":
      return [
        { label: "현재 플랜", value: `${planName} · App Store 결제` },
        // 서버 `nextBillingDate`(active + 자동 갱신일 때만 값, W2). 없으면 행 생략.
        sub.nextBillingDate ? { label: "다음 갱신 예정", value: formatMonthDay(sub.nextBillingDate) } : null,
        APPLE_PAYMENT_ROW,
        guardianRow,
      ].filter(present);
    case "apple_cancel_scheduled": {
      const until = appleUsableUntilLabel(sub);
      return [
        { label: "현재 플랜", value: `${planName}(해지 예약) · App Store 결제` },
        until ? { label: "이용 기간", value: until } : null,
        APPLE_PAYMENT_ROW,
        guardianRow,
      ].filter(present);
    }
    case "apple_past_due":
      return [{ label: "현재 플랜", value: `${planName} · App Store 결제` }, usableUntil(sub), APPLE_PAYMENT_ROW, guardianRow].filter(present);
    case "apple_ended":
      return [{ label: "현재 플랜", value: "이용 종료" }, guardianRow].filter(present);
  }
}

function buttons(kind: ManageStatusKind, sub: BillingSubscriptionResponse): ManageButton[] {
  const { actions } = sub;
  switch (kind) {
    case "toss_active":
      return [actions.changeCard ? BUTTON.changeCard : null, actions.cancel ? BUTTON.cancel : null].filter(present);
    case "toss_cancel_scheduled":
      // 카드 삭제면 "카드 변경"(보조)을 "구독 계속하기" 앞에 둔다(3-2 B2). 표시는 서버 `actions.changeCard`가 정한다.
      return [
        isCardDeleted(sub) && actions.changeCard ? BUTTON.changeCardSecondary : null,
        actions.cancelImmediate === true ? BUTTON.cancelImmediate : null,
        actions.undoCancel ? BUTTON.undoCancel : null,
      ].filter(present);
    case "toss_past_due":
      return [
        actions.changeCard ? BUTTON.changeCardThenPay : null,
        actions.retry ? BUTTON.retry : null,
        actions.cancel ? BUTTON.cancel : null,
      ].filter(present);
    case "toss_ended":
      return [BUTTON.resubscribe];
    // 웹은 "App Store에서 구독 관리" 버튼을 그리지 않는다(메모 `492:518`, L1 §4.4). 토스 재결제·카드 변경·해지도 그리지 않는다.
    case "apple_active":
    case "apple_cancel_scheduled":
    case "apple_past_due":
      return guardianRequest(sub)?.requestable ? [BUTTON.requestGuardian] : [];
    case "apple_ended":
      return [BUTTON.appleResubscribe];
  }
}

function notice(kind: ManageStatusKind, sub: BillingSubscriptionResponse): ManageNotice | null {
  switch (kind) {
    case "toss_past_due":
      // 서버 문구가 있으면 서버 문구(기간 끝 날짜 포함) 우선, 없으면 L1 §4.1 문구.
      return { kind: "pastDue", message: sub.notice ?? PAST_DUE_MESSAGE };
    case "toss_ended":
      // V-5b: 서버 사유별 문구(해지·결제 실패·환불·종료)를 우선 쓴다. 없을 때(이전 서버)만 만료는 L1 §4.1 "갱신 실패·만료" 문구,
      // 환불은 결제 실패 문구를 쓰지 않고 안내 없음(오너 확인, DN-21).
      if (sub.notice) return { kind: "ended", message: sub.notice };
      return sub.status === "refunded" ? null : { kind: "ended", message: PAST_DUE_MESSAGE };
    case "apple_active":
    case "apple_cancel_scheduled":
      return { kind: "apple" };
    case "apple_past_due":
      // 토스 PAST_DUE_MESSAGE("카드를 확인해 주세요")는 쓰지 않는다(카드가 없다, design §3.3).
      return { kind: "applePastDue", message: sub.notice ?? APPLE_PAST_DUE_MESSAGE };
    case "apple_ended":
      // L1에 Apple 만료·환불 전용 문구가 없다 — 서버 문구가 있을 때만(DN-21과 같은 원칙).
      // 결제 실패 만료(서버 `noticeCode: "apple_payment_failed"`, 2026-11-29 오너 결정)는 Apple past_due와 같은 형태(서버 문구 + iPad 설정 경로).
      if (!sub.notice) return null;
      return isApplePaymentFailedEnded(sub) ? { kind: "applePastDue", message: sub.notice } : { kind: "ended", message: sub.notice };
    // 카드 삭제 안내는 웹 상수 — 해지 예약의 서버 해지 문구(`sub.notice`)가 덮지 않는다(3-2 design §1.1).
    case "toss_active":
      return isCardDeleted(sub) ? { kind: "cardDeleted", message: CARD_DELETED_MESSAGE } : null;
    case "toss_cancel_scheduled":
      return isCardDeleted(sub) ? { kind: "cardDeleted", message: CARD_DELETED_CANCEL_SCHEDULED_MESSAGE } : null;
  }
}

/**
 * 미성년 Apple 구독자이고 보호자 동의가 승인 전이면 안내(3A W4). 만료·환불(apple_ended)·토스에는 띄우지 않는다.
 * 요청 버튼은 서버 `actions.requestGuardian`이 true일 때만(보호자 본인확인 절차 전에는 false — 약관 v1.2 제6조의8 제2항, 2026-12-20).
 * 그때 "요청해 주세요" 문구는 요청할 수 없다는 안내로 바꾼다.
 */
function guardianRequest(sub: BillingSubscriptionResponse): { message: string; requestable: boolean } | null {
  if (sub.provider !== "apple" || !sub.guardian || sub.guardian.status === "approved") return null;
  if (sub.status !== "active" && sub.status !== "cancel_scheduled" && sub.status !== "past_due") return null;
  const base = GUARDIAN_NOTICE[sub.guardian.status];
  if (sub.actions.requestGuardian === true) return base;
  const askOnly = sub.guardian.status === "none" || sub.guardian.status === "expired";
  return { message: askOnly ? GUARDIAN_REQUEST_UNAVAILABLE_MESSAGE : base.message, requestable: false };
}

function guardianNoticeOf(sub: BillingSubscriptionResponse): ManageGuardianNotice | null {
  const request = guardianRequest(sub);
  return request ? { kind: "guardian", message: request.message } : null;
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
    guardianNotice: guardianNoticeOf(sub),
    buttons: buttons(kind, sub),
    recentPayments: toPaymentTableRows(sub.recentPayments.slice(0, 1)),
    // Apple 네 하위 상태 모두 Apple 거래가 있다(design C3).
    paymentsFootnote: sub.provider === "apple" ? APPLE_RECEIPT_FOOTNOTE : null,
    cancelUntilLabel: sub.currentPeriodLastDay ? formatMonthDay(sub.currentPeriodLastDay) : null,
    immediateRefundAvailable: sub.actions.cancelImmediate === true,
  };
}
