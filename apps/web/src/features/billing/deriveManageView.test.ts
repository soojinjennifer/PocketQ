import type { BillingSubscriptionResponse } from "shared-types";
import { describe, expect, it } from "vitest";
import {
  APPLE_PAST_DUE_MESSAGE,
  CARD_DELETED_CANCEL_SCHEDULED_MESSAGE,
  CARD_DELETED_MESSAGE,
  deriveManageView,
  GUARDIAN_REQUEST_UNAVAILABLE_MESSAGE,
  isApplePaymentFailedEnded,
  isCardDeleted,
  PAST_DUE_MESSAGE,
  RETRY_BUSY_LABEL,
  UNDO_CANCEL_BUSY_LABEL,
} from "./deriveManageView";

const NO_ACTIONS = { cancel: false, undoCancel: false, changeCard: false, retry: false, manageInAppStore: false };

function sub(overrides: Partial<BillingSubscriptionResponse>): BillingSubscriptionResponse {
  return {
    provider: "toss",
    status: "active",
    planName: "Basic",
    amount: 27000,
    currentPeriodEnd: "2027-01-29T15:00:00.000Z",
    currentPeriodLastDay: "2027-01-29",
    nextBillingDate: "2027-01-30",
    usableUntilDate: null,
    cancelScheduled: false,
    canUndoCancel: false,
    card: { company: "신한", numberMasked: "****1234" },
    cardStatus: "active",
    pastDue: null,
    guardian: null,
    actions: { ...NO_ACTIONS, cancel: true, changeCard: true },
    notice: null,
    recentPayments: [],
    ...overrides,
  };
}

function ready(input: BillingSubscriptionResponse) {
  const view = deriveManageView(input);
  if (view.kind !== "ready") throw new Error("ready 아님");
  return view;
}

describe("deriveManageView", () => {
  it("구독 이력 없음·첫 결제 전(incomplete)은 구독 신청으로", () => {
    expect(deriveManageView(sub({ provider: null, status: null }))).toEqual({ kind: "redirect", to: "/billing/subscribe" });
    expect(deriveManageView(sub({ status: "incomplete" }))).toEqual({ kind: "redirect", to: "/billing/subscribe" });
  });

  it("8A active: 다음 결제일·등록 카드, 버튼은 actions대로", () => {
    const view = ready(sub({}));
    expect(view.status).toBe("toss_active");
    expect(view.planRows).toEqual([
      { label: "현재 플랜", value: "Basic" },
      { label: "다음 결제일", value: "2027년 1월 30일" },
      { label: "등록 카드", value: "신한 ****1234" },
    ]);
    expect(view.buttons.map((b) => b.label)).toEqual(["카드 변경", "구독 해지"]);
    expect(view.cancelUntilLabel).toBe("1월 29일");
    expect(view.notice).toBeNull();
    expect(ready(sub({ actions: NO_ACTIONS })).buttons).toEqual([]);
  });

  it("8B cancel_scheduled: '(해지 예약)'·이용 기간, 버튼은 구독 계속하기만", () => {
    const view = ready(
      sub({ status: "cancel_scheduled", nextBillingDate: null, usableUntilDate: "2027-01-29", actions: { ...NO_ACTIONS, undoCancel: true, changeCard: true } }),
    );
    expect(view.planRows.slice(0, 2)).toEqual([
      { label: "현재 플랜", value: "Basic(해지 예약)" },
      { label: "이용 기간", value: "1월 29일까지 이용 가능" },
    ]);
    expect(view.buttons.map((b) => b.id)).toEqual(["undoCancel"]);
  });

  it("past_due: 서버 문구 우선, 없으면 L1 문구 / 버튼 카드 변경 후 결제하기·결제 다시 시도·구독 해지", () => {
    const actions = { ...NO_ACTIONS, cancel: true, changeCard: true, retry: true };
    const view = ready(sub({ status: "past_due", nextBillingDate: null, actions, notice: "서버 문구" }));
    expect(view.notice).toEqual({ kind: "pastDue", message: "서버 문구" });
    expect(view.buttons.map((b) => [b.id, b.label])).toEqual([
      ["changeCard", "카드 변경 후 결제하기"],
      ["retry", "결제 다시 시도"],
      ["cancel", "구독 해지"],
    ]);
    expect(ready(sub({ status: "past_due", actions })).notice).toEqual({ kind: "pastDue", message: PAST_DUE_MESSAGE });
  });

  it("expired: 이용 종료 + L1 §4.1 문구 + '구독 다시 시작하기'(L1 `:191`, past_due의 '카드 변경 후 결제하기'가 아님)", () => {
    const view = ready(sub({ status: "expired", actions: NO_ACTIONS }));
    expect(view.planRows).toEqual([{ label: "현재 플랜", value: "이용 종료" }]);
    expect(view.notice).toEqual({ kind: "ended", message: PAST_DUE_MESSAGE });
    expect(view.buttons.map((b) => [b.id, b.label])).toEqual([["resubscribe", "구독 다시 시작하기"]]);
    expect(ready(sub({ status: "refunded", actions: NO_ACTIONS })).buttons.map((b) => b.label)).toEqual(["구독 다시 시작하기"]);
  });

  it("expired: 서버 사유별 문구가 있으면 그 문구(V-5b — 해지 만료에 결제 실패 문구를 쓰지 않는다)", () => {
    const canceled = "Basic 구독 기간이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요.";
    const view = ready(sub({ status: "expired", actions: NO_ACTIONS, notice: canceled }));
    expect(view.notice).toEqual({ kind: "ended", message: canceled });
    expect(JSON.stringify(view)).not.toContain(PAST_DUE_MESSAGE);
    expect(view.buttons.map((b) => b.id)).toEqual(["resubscribe"]);
  });

  it("refunded: 이용 종료, 결제 실패 문구는 쓰지 않음(서버 문구가 있을 때만 안내)", () => {
    const view = ready(sub({ status: "refunded", actions: NO_ACTIONS }));
    expect(view.planRows).toEqual([{ label: "현재 플랜", value: "이용 종료" }]);
    expect(view.notice).toBeNull();
    expect(view.buttons.map((b) => b.id)).toEqual(["resubscribe"]);
    const refunded = "환불이 처리되어 Basic 이용이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요.";
    expect(ready(sub({ status: "refunded", notice: refunded })).notice).toEqual({ kind: "ended", message: refunded });
  });

  it("카드 삭제·카드 정보 없음은 등록 카드 행 생략", () => {
    expect(ready(sub({ cardStatus: "deleted" })).planRows.map((r) => r.label)).not.toContain("등록 카드");
    expect(ready(sub({ card: { company: null, numberMasked: null } })).planRows.map((r) => r.label)).not.toContain("등록 카드");
  });

  it("보호자 동의 행: 상태 · 이름 · KST 날짜, 일부 없으면 있는 것만", () => {
    const view = ready(sub({ guardian: { status: "approved", decidedAt: "2026-12-30T01:00:00.000Z", nameMasked: "김*희" } }));
    expect(view.planRows.at(-1)).toEqual({ label: "보호자 동의", value: "완료 · 김*희 · 12월 30일" });
    const none = ready(sub({ guardian: { status: "none", decidedAt: null, nameMasked: null } }));
    expect(none.planRows.at(-1)).toEqual({ label: "보호자 동의", value: "요청 전" });
  });

  const APPLE = { provider: "apple" as const, card: null, cardStatus: null };

  it("8D apple_active: App Store 결제 행·안내·영수증 안내, 다음 갱신 예정은 서버 nextBillingDate, 버튼 없음", () => {
    const view = ready(sub({ ...APPLE, actions: { ...NO_ACTIONS, manageInAppStore: true } }));
    expect(view.status).toBe("apple_active");
    expect(view.planRows).toEqual([
      { label: "현재 플랜", value: "Basic · App Store 결제" },
      { label: "다음 갱신 예정", value: "1월 30일" },
      { label: "결제 수단", value: "App Store 결제" },
    ]);
    expect(view.notice).toEqual({ kind: "apple" });
    expect(view.guardianNotice).toBeNull();
    expect(view.buttons).toEqual([]);
    expect(view.paymentsFootnote).toBe("영수증은 Apple 구매 내역에서 확인할 수 있어요.");
  });

  it("apple_active: nextBillingDate가 null이면 currentPeriodEnd로 계산하지 않고 행 생략(W2, A6 회귀)", () => {
    const view = ready(sub({ ...APPLE, nextBillingDate: null }));
    expect(view.planRows.map((r) => r.label)).toEqual(["현재 플랜", "결제 수단"]);
  });

  it("apple_cancel_scheduled: '(해지 예약) · App Store 결제'·'M월 D일 HH:MM까지 이용 가능', 다음 갱신 예정 없음, 버튼 없음", () => {
    const view = ready(
      sub({
        ...APPLE,
        status: "cancel_scheduled",
        nextBillingDate: null,
        usableUntilDate: "2027-01-30",
        currentPeriodEnd: "2027-01-30T05:05:00.000Z",
        cancelScheduled: true,
        actions: { ...NO_ACTIONS, manageInAppStore: true },
      }),
    );
    expect(view.status).toBe("apple_cancel_scheduled");
    expect(view.planRows).toEqual([
      { label: "현재 플랜", value: "Basic(해지 예약) · App Store 결제" },
      { label: "이용 기간", value: "1월 30일 14:05까지 이용 가능" },
      { label: "결제 수단", value: "App Store 결제" },
    ]);
    expect(view.notice).toEqual({ kind: "apple" });
    expect(view.buttons).toEqual([]);
    expect(view.paymentsFootnote).not.toBeNull();
  });

  it("apple_past_due: 서버 문구 우선·없으면 L1 :526, 토스 카드 문구·버튼 없음", () => {
    const allActions = { cancel: true, undoCancel: true, changeCard: true, retry: true, manageInAppStore: true };
    const view = ready(sub({ ...APPLE, status: "past_due", nextBillingDate: null, notice: "서버 Apple 문구", actions: allActions }));
    expect(view.status).toBe("apple_past_due");
    expect(view.planRows).toEqual([
      { label: "현재 플랜", value: "Basic · App Store 결제" },
      { label: "결제 수단", value: "App Store 결제" },
    ]);
    expect(view.notice).toEqual({ kind: "applePastDue", message: "서버 Apple 문구" });
    // 서버 actions가 잘못 와도 Apple에는 토스 버튼을 그리지 않는다.
    expect(view.buttons).toEqual([]);
    const fallback = ready(sub({ ...APPLE, status: "past_due", nextBillingDate: null }));
    expect(fallback.notice).toEqual({ kind: "applePastDue", message: APPLE_PAST_DUE_MESSAGE });
    expect(JSON.stringify(fallback)).not.toContain(PAST_DUE_MESSAGE);
  });

  it("apple_ended: expired·refunded 같은 화면 — 이용 종료 + '구독 다시 시작하기' 1개(토스와 같은 문구), 서버 문구 있을 때만 안내", () => {
    for (const status of ["expired", "refunded"] as const) {
      const view = ready(sub({ ...APPLE, status, nextBillingDate: null, actions: NO_ACTIONS }));
      expect(view.status).toBe("apple_ended");
      expect(view.planRows).toEqual([{ label: "현재 플랜", value: "이용 종료" }]);
      expect(view.notice).toBeNull();
      expect(view.buttons.map((b) => [b.id, b.label])).toEqual([["resubscribe", "구독 다시 시작하기"]]);
      expect(view.paymentsFootnote).toBe("영수증은 Apple 구매 내역에서 확인할 수 있어요.");
    }
    expect(ready(sub({ ...APPLE, status: "expired", notice: "서버 문구" })).notice).toEqual({ kind: "ended", message: "서버 문구" });
  });

  it("apple_ended + noticeCode apple_payment_failed(결제 실패 만료, 2026-11-29): Apple past_due 형태(서버 문구 + iPad 설정 경로)", () => {
    const failed = sub({ ...APPLE, status: "expired", nextBillingDate: null, actions: NO_ACTIONS, notice: "서버 Apple 결제 실패 문구", noticeCode: "apple_payment_failed" });
    expect(isApplePaymentFailedEnded(failed)).toBe(true);
    const view = ready(failed);
    expect(view.status).toBe("apple_ended");
    expect(view.notice).toEqual({ kind: "applePastDue", message: "서버 Apple 결제 실패 문구" });
    expect(view.buttons.map((b) => b.id)).toEqual(["resubscribe"]);
    // 코드가 없으면(해지·환불 만료, 이전 서버) 기존대로 — 서버 문구가 있을 때만 ended.
    expect(isApplePaymentFailedEnded(sub({ ...APPLE, status: "expired", noticeCode: null }))).toBe(false);
    expect(ready(sub({ ...APPLE, status: "refunded", notice: null, noticeCode: null })).notice).toBeNull();
    // 코드만 있고 문구가 없으면 안내하지 않는다(웹은 새 문구를 만들지 않는다).
    expect(ready(sub({ ...APPLE, status: "expired", notice: null, noticeCode: "apple_payment_failed" })).notice).toBeNull();
  });

  it("Apple incomplete·status null은 구독 신청으로", () => {
    expect(deriveManageView(sub({ ...APPLE, status: "incomplete" }))).toEqual({ kind: "redirect", to: "/billing/subscribe" });
    expect(deriveManageView(sub({ ...APPLE, status: null }))).toEqual({ kind: "redirect", to: "/billing/subscribe" });
  });

  it("W4 미성년 Apple 구독자 보호자 동의 안내: 상태별 문구·'보호자 동의 요청하기'(철회는 버튼 없음)", () => {
    const guardian = (status: "none" | "pending" | "declined" | "expired" | "revoked" | "approved") => ({
      status,
      decidedAt: null,
      nameMasked: null,
    });
    const cases = [
      ["none", "보호자 동의가 필요해요. 보호자에게 동의를 요청해 주세요.", true],
      ["expired", "보호자 동의가 필요해요. 보호자에게 동의를 요청해 주세요.", true],
      ["pending", "보호자 동의를 기다리고 있어요.", true],
      ["declined", "보호자가 동의하지 않았어요. 환불은 Apple에 요청할 수 있어요.", true],
      ["revoked", "보호자가 동의를 철회했어요. 구독 해지는 iPad 설정 > Apple 계정 > 구독에서 할 수 있어요.", false],
    ] as const;
    for (const [status, message, button] of cases) {
      for (const subStatus of ["active", "cancel_scheduled", "past_due"] as const) {
        const view = ready(sub({ ...APPLE, status: subStatus, guardian: guardian(status), actions: { ...NO_ACTIONS, requestGuardian: true } }));
        expect(view.guardianNotice).toEqual({ kind: "guardian", message });
        expect(view.buttons.map((b) => b.id)).toEqual(button ? ["requestGuardian"] : []);
      }
    }
    expect(ready(sub({ ...APPLE, guardian: guardian("approved") })).guardianNotice).toBeNull();
    expect(ready(sub({ ...APPLE, status: "expired", guardian: guardian("none") })).guardianNotice).toBeNull();
    // 토스 구독자에게는 띄우지 않는다.
    expect(ready(sub({ guardian: guardian("none") })).guardianNotice).toBeNull();
  });

  it("보호자 본인확인 절차 전(actions.requestGuardian false·생략): 요청 버튼 없음, none·expired는 요청 불가 안내", () => {
    const guardian = (status: "none" | "pending" | "declined" | "expired") => ({ status, decidedAt: null, nameMasked: null });
    const cases = [
      ["none", GUARDIAN_REQUEST_UNAVAILABLE_MESSAGE],
      ["expired", GUARDIAN_REQUEST_UNAVAILABLE_MESSAGE],
      ["pending", "보호자 동의를 기다리고 있어요."],
      ["declined", "보호자가 동의하지 않았어요. 환불은 Apple에 요청할 수 있어요."],
    ] as const;
    for (const [status, message] of cases) {
      for (const actions of [NO_ACTIONS, { ...NO_ACTIONS, requestGuardian: false }]) {
        const view = ready(sub({ ...APPLE, guardian: guardian(status), actions }));
        expect(view.guardianNotice).toEqual({ kind: "guardian", message });
        expect(view.buttons).toEqual([]);
      }
    }
  });

  it("최근 결제는 1건까지만(DN-5)", () => {
    const item = {
      id: "a",
      provider: "toss" as const,
      kind: "initial" as const,
      paidAt: "x",
      paidDate: "2026-12-30",
      periodStart: "x",
      periodEnd: "x",
      periodStartDate: "2026-12-30",
      periodLastDay: "2027-01-29",
      amount: 27000,
      status: "paid" as const,
      statusLabel: "완료",
      receiptUrl: null,
      receiptNote: null,
    };
    expect(ready(sub({ recentPayments: [item, { ...item, id: "b" }] })).recentPayments.map((r) => r.id)).toEqual(["a"]);
  });
});

describe("deriveManageView — 3-2 카드 삭제(W1)·대기 라벨(D-3)", () => {
  const DELETED = { cardStatus: "deleted" as const, noticeCode: "card_deleted" as const };
  const SCHEDULED = {
    status: "cancel_scheduled" as const,
    nextBillingDate: null,
    usableUntilDate: "2027-01-29",
    cancelScheduled: true,
    canUndoCancel: true,
    notice: "1월 29일까지 이용할 수 있어요.",
    actions: { ...NO_ACTIONS, undoCancel: true, changeCard: true },
  };

  it("isCardDeleted: noticeCode card_deleted 또는 cardStatus deleted", () => {
    expect(isCardDeleted(sub({}))).toBe(false);
    expect(isCardDeleted(sub({ noticeCode: null }))).toBe(false);
    expect(isCardDeleted(sub({ noticeCode: "card_deleted" }))).toBe(true);
    expect(isCardDeleted(sub({ cardStatus: "deleted" }))).toBe(true);
  });

  it("toss_active + 삭제: cardDeleted 안내(C-1), 등록 카드 행 생략, 버튼 그대로(카드 변경·구독 해지)", () => {
    const view = ready(sub(DELETED));
    expect(view.notice).toEqual({ kind: "cardDeleted", message: CARD_DELETED_MESSAGE });
    expect(view.planRows.map((r) => r.label)).toEqual(["현재 플랜", "다음 결제일"]);
    expect(view.buttons.map((b) => [b.id, b.label, b.variant])).toEqual([
      ["changeCard", "카드 변경", "pill-primary"],
      ["cancel", "구독 해지", "pill-glass"],
    ]);
    // noticeCode만 와도(서버 3-2) 안내한다.
    expect(ready(sub({ noticeCode: "card_deleted" })).notice?.kind).toBe("cardDeleted");
  });

  it("toss_active + 삭제: 서버 notice가 있어도 웹 상수 문구", () => {
    expect(ready(sub({ ...DELETED, notice: "서버 문구" })).notice).toEqual({ kind: "cardDeleted", message: CARD_DELETED_MESSAGE });
  });

  it("toss_cancel_scheduled + 삭제(B2): C-4 안내가 서버 해지 문구를 대신하고, 카드 변경(glass)·구독 계속하기(primary) 순서", () => {
    const view = ready(sub({ ...SCHEDULED, ...DELETED }));
    expect(view.notice).toEqual({ kind: "cardDeleted", message: CARD_DELETED_CANCEL_SCHEDULED_MESSAGE });
    expect(view.planRows.map((r) => r.label)).not.toContain("등록 카드");
    expect(view.buttons.map((b) => [b.id, b.label, b.variant])).toEqual([
      ["changeCard", "카드 변경", "pill-glass"],
      ["undoCancel", "구독 계속하기", "pill-primary"],
    ]);
  });

  it("toss_cancel_scheduled + 삭제: actions.changeCard가 false면 카드 변경 버튼 없음(안내는 유지)", () => {
    const view = ready(sub({ ...SCHEDULED, ...DELETED, actions: { ...NO_ACTIONS, undoCancel: true } }));
    expect(view.buttons.map((b) => b.id)).toEqual(["undoCancel"]);
    expect(view.notice?.kind).toBe("cardDeleted");
  });

  it("toss_cancel_scheduled 카드 정상: 안내 없음·구독 계속하기만(회귀)", () => {
    const view = ready(sub(SCHEDULED));
    expect(view.notice).toBeNull();
    expect(view.buttons.map((b) => b.id)).toEqual(["undoCancel"]);
  });

  it("toss_past_due + 삭제: 기존 pastDue(서버 문구 우선) 그대로", () => {
    const actions = { ...NO_ACTIONS, cancel: true, changeCard: true, retry: true };
    const view = ready(sub({ status: "past_due", nextBillingDate: null, actions, notice: "서버 문구", cardStatus: "deleted" }));
    expect(view.notice).toEqual({ kind: "pastDue", message: "서버 문구" });
    expect(view.buttons.map((b) => b.label)).toEqual(["카드 변경 후 결제하기", "결제 다시 시도", "구독 해지"]);
  });

  it("busyLabel: 결제 다시 시도·구독 계속하기만", () => {
    const pastDue = ready(sub({ status: "past_due", actions: { ...NO_ACTIONS, cancel: true, changeCard: true, retry: true } }));
    expect(pastDue.buttons.map((b) => [b.id, b.busyLabel])).toEqual([
      ["changeCard", undefined],
      ["retry", RETRY_BUSY_LABEL],
      ["cancel", undefined],
    ]);
    expect(ready(sub(SCHEDULED)).buttons[0]?.busyLabel).toBe(UNDO_CANCEL_BUSY_LABEL);
    expect(RETRY_BUSY_LABEL).toBe("결제를 확인하고 있어요");
    expect(UNDO_CANCEL_BUSY_LABEL).toBe("구독을 다시 시작하고 있어요");
  });
});
