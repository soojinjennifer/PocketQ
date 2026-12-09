import type { BillingStatusResponse } from "shared-types";
import { describe, expect, it } from "vitest";
import {
  deriveSubscribePlanRows,
  GUARDIAN_NOT_REQUIRED,
  SUBSCRIBE_PLAN_LOADING,
  SUBSCRIBE_PLAN_NONE,
} from "./deriveSubscribePlanRows";

function status(entitlement: BillingStatusResponse["entitlement"]): BillingStatusResponse {
  return {
    entitlement,
    canUseAi: entitlement !== "expired",
    freeAccessEndAt: null,
    trialEndsAt: null,
    openPromoEndAt: "2026-12-29T15:00:00.000Z",
    notice: null,
    subscription: null,
    serverNow: "2026-12-08T03:00:00.000Z",
    checkoutAvailable: true,
  };
}

const values = (rows: ReturnType<typeof deriveSubscribePlanRows>) => rows.map((row) => [row.label, row.value]);

describe("deriveSubscribePlanRows (BILL-3A/3B 현재 플랜 카드, Q-8)", () => {
  it.each([
    ["open_promo", "오픈 무료"],
    ["trial", "무료 체험"],
    ["expired", "이용 종료"],
  ] as const)("%s → 현재 플랜 '%s', 다음 결제일·등록 카드 '없음', 성인은 보호자 동의 '필요 없음'", (entitlement, label) => {
    expect(values(deriveSubscribePlanRows({ status: status(entitlement), isMinor: false, guardian: null }))).toEqual([
      ["현재 플랜", label],
      ["다음 결제일", SUBSCRIBE_PLAN_NONE],
      ["등록 카드", SUBSCRIBE_PLAN_NONE],
      ["보호자 동의", GUARDIAN_NOT_REQUIRED],
    ]);
  });

  it("상태 조회 전이면 현재 플랜 '확인 중', 미성년 보호자 조회 전도 '확인 중'", () => {
    expect(values(deriveSubscribePlanRows({ status: null, isMinor: true, guardian: null }))).toEqual([
      ["현재 플랜", SUBSCRIBE_PLAN_LOADING],
      ["다음 결제일", SUBSCRIBE_PLAN_NONE],
      ["등록 카드", SUBSCRIBE_PLAN_NONE],
      ["보호자 동의", SUBSCRIBE_PLAN_LOADING],
    ]);
  });

  it("미성년은 보호자 상태 · 이름 · 결정일(KST), 없는 값은 건너뛴다", () => {
    const approved = deriveSubscribePlanRows({
      status: status("trial"),
      isMinor: true,
      guardian: { status: "approved", guardianNameMasked: "김*수", decidedAt: "2026-11-30T15:00:00.000Z" },
    });
    expect(approved[3]).toEqual({ label: "보호자 동의", value: "완료 · 김*수 · 12월 1일" });
    const pending = deriveSubscribePlanRows({
      status: status("trial"),
      isMinor: true,
      guardian: { status: "pending" },
    });
    expect(pending[3]).toEqual({ label: "보호자 동의", value: "대기" });
  });

  it("재결제(retry)면 다음 결제일·등록 카드는 미리보기 값(재결제 카드와 같은 출처), checkout(retry null)은 '없음'", () => {
    const retry = deriveSubscribePlanRows({
      status: status("trial"),
      isMinor: false,
      guardian: null,
      retry: { card: { company: "신한", numberMasked: "****123*" }, nextBillingDate: "2027-01-30" },
    });
    expect(retry[1]).toEqual({ label: "다음 결제일", value: "2027년 1월 30일" });
    expect(retry[2]).toEqual({ label: "등록 카드", value: "신한 ****123*" });
    const checkout = deriveSubscribePlanRows({ status: status("trial"), isMinor: false, guardian: null, retry: null });
    expect(checkout[1]).toEqual({ label: "다음 결제일", value: SUBSCRIBE_PLAN_NONE });
    expect(checkout[2]).toEqual({ label: "등록 카드", value: SUBSCRIBE_PLAN_NONE });
  });

  it.each([
    ["카드 없음·날짜 빈 값", { card: null, nextBillingDate: "" }, SUBSCRIBE_PLAN_NONE, SUBSCRIBE_PLAN_NONE],
    ["카드사·번호 모두 null, 날짜 null", { card: { company: null, numberMasked: null }, nextBillingDate: null }, SUBSCRIBE_PLAN_NONE, SUBSCRIBE_PLAN_NONE],
    ["번호만 있음", { card: { company: null, numberMasked: "****123*" }, nextBillingDate: null }, SUBSCRIBE_PLAN_NONE, "****123*"],
  ] as const)("재결제 값이 비면 '없음'으로 돌아간다 — %s", (_name, retry, date, card) => {
    const rows = deriveSubscribePlanRows({ status: status("trial"), isMinor: false, guardian: null, retry });
    expect(rows[1]).toEqual({ label: "다음 결제일", value: date });
    expect(rows[2]).toEqual({ label: "등록 카드", value: card });
  });
});
