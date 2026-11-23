import type { BillingStatusResponse } from "shared-types";

export type BillingNotice = NonNullable<BillingStatusResponse["notice"]>;

export interface BillingStatusView {
  notice: BillingNotice | null;
  /**
   * 전체 응답(결제 Phase 2 — 설정 요약·`checkoutAvailable`). 조회 전·실패면 null.
   * 선택 필드인 이유: Phase 1 테스트가 이 훅을 `{ notice }`만으로 mock한다 — 없으면 null과 같게 본다.
   */
  status?: BillingStatusResponse | null;
}

/** 결제(구독 신청)를 열 수 있는지. 필드가 없거나(Phase 1 서버) 조회 전·실패면 false(Q-O1 "닫힘"). */
export function isCheckoutAvailable(view: BillingStatusView): boolean {
  return view.status?.checkoutAvailable === true;
}
