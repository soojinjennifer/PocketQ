import type { BillingSubscriptionResponse } from "shared-types";
import { describe, expect, it } from "vitest";
import { deriveManageView, PAST_DUE_MESSAGE } from "./deriveManageView";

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

  it("expired: 이용 종료 + L1 §4.1 문구 + 구독 신청 버튼", () => {
    const view = ready(sub({ status: "expired", actions: NO_ACTIONS }));
    expect(view.planRows).toEqual([{ label: "현재 플랜", value: "이용 종료" }]);
    expect(view.notice).toEqual({ kind: "ended", message: PAST_DUE_MESSAGE });
    expect(view.buttons.map((b) => b.id)).toEqual(["resubscribe"]);
  });

  it("refunded: 이용 종료, 결제 실패 문구는 쓰지 않음(서버 문구가 있을 때만 안내)", () => {
    const view = ready(sub({ status: "refunded", actions: NO_ACTIONS }));
    expect(view.planRows).toEqual([{ label: "현재 플랜", value: "이용 종료" }]);
    expect(view.notice).toBeNull();
    expect(view.buttons.map((b) => b.id)).toEqual(["resubscribe"]);
    expect(ready(sub({ status: "refunded", notice: "환불이 완료되었어요." })).notice).toEqual({
      kind: "ended",
      message: "환불이 완료되었어요.",
    });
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

  it("Apple: App Store 결제 행·안내·영수증 안내, 버튼 없음", () => {
    const view = ready(sub({ provider: "apple", card: null, cardStatus: null, actions: { ...NO_ACTIONS, manageInAppStore: true } }));
    expect(view.status).toBe("apple");
    expect(view.planRows).toEqual([
      { label: "현재 플랜", value: "Basic · App Store 결제" },
      { label: "다음 갱신 예정", value: "1월 30일" },
      { label: "결제 수단", value: "App Store 결제" },
    ]);
    expect(view.notice).toEqual({ kind: "apple" });
    expect(view.buttons).toEqual([]);
    expect(view.paymentsFootnote).toBe("영수증은 Apple 구매 내역에서 확인할 수 있어요.");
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
