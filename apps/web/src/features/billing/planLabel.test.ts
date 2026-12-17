import type { BillingStatusResponse } from "shared-types";
import { describe, expect, it } from "vitest";
import { planLabel } from "./planLabel";

function status(entitlement: BillingStatusResponse["entitlement"]): BillingStatusResponse {
  return {
    entitlement,
    canUseAi: entitlement !== "expired",
    freeAccessEndAt: null,
    trialEndsAt: null,
    openPromoEndAt: "2026-12-29T15:00:00.000Z",
    notice: null,
    subscription: null,
    serverNow: "2027-01-10T03:00:00.000Z",
  };
}

describe("planLabel", () => {
  it("상태별 현재 플랜 표기(선불 크레딧 C1 포함)", () => {
    expect(planLabel(status("basic_active"))).toBe("Basic");
    expect(planLabel(status("open_promo"))).toBe("오픈 무료");
    expect(planLabel(status("trial"))).toBe("무료 체험");
    expect(planLabel(status("credit"))).toBe("선불 크레딧");
    expect(planLabel(status("expired"))).toBe("이용 종료");
  });
});
