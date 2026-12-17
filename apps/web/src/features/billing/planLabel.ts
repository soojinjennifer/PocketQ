import type { BillingStatusResponse } from "shared-types";

/** L1 §4.4 "현재 플랜" 표기. */
export function planLabel(status: BillingStatusResponse): string {
  switch (status.entitlement) {
    case "basic_active":
      return status.subscription?.status === "cancel_scheduled" ? "Basic(해지 예약)" : "Basic";
    case "open_promo":
      return "오픈 무료";
    case "trial":
      return "무료 체험";
    // 선불 크레딧(서버 C1). 다른 플랜처럼 이름만 둔다 — 설정 행은 뒤에 " 이용 중"을 붙인다(deriveSettingsRows). 최종 문구는 C4(BILL-10F).
    case "credit":
      return "선불 크레딧";
    case "expired":
      return "이용 종료";
  }
}
