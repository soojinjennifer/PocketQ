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
    case "expired":
      return "이용 종료";
  }
}
