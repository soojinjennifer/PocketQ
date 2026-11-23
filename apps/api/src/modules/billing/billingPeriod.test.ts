import { describe, expect, it } from "vitest";
import { kst } from "../../test-support/billingFixtures";
import { billingDateForPeriodEnd, billingDateInMonth, computeFirstPeriod, formatKstDate, lastDayOfMonth } from "./billingPeriod";

describe("computeFirstPeriod (L1 §5.2)", () => {
  it("1/15 14:00 → 결제일 2/15, period_end 2/16 00:00, next_billing_at 2/15 00:00", () => {
    const p = computeFirstPeriod(kst("2027-01-15T14:00"));
    expect(p.anchorDay).toBe(15);
    expect(formatKstDate(p.nextBillingDate)).toBe("2027-02-15");
    expect(p.periodEnd.toISOString()).toBe(kst("2027-02-16T00:00").toISOString());
    expect(p.nextBillingAt.toISOString()).toBe(kst("2027-02-15T00:00").toISOString());
    expect(p.periodEnd.getTime() - p.nextBillingAt.getTime()).toBe(24 * 3600 * 1000);
  });

  it("1/31 → 2/28(평년), period_end 3/1 00:00", () => {
    const p = computeFirstPeriod(kst("2027-01-31T09:00"));
    expect(p.anchorDay).toBe(31);
    expect(formatKstDate(p.nextBillingDate)).toBe("2027-02-28");
    expect(p.periodEnd.toISOString()).toBe(kst("2027-03-01T00:00").toISOString());
  });

  it("1/31 → 2/29(윤년 2028)", () => {
    expect(formatKstDate(computeFirstPeriod(kst("2028-01-31T09:00")).nextBillingDate)).toBe("2028-02-29");
  });

  it("3/30 → 4/30, 12/15 → 다음 해 1/15", () => {
    expect(formatKstDate(computeFirstPeriod(kst("2027-03-30T10:00")).nextBillingDate)).toBe("2027-04-30");
    expect(formatKstDate(computeFirstPeriod(kst("2026-12-15T10:00")).nextBillingDate)).toBe("2027-01-15");
  });

  it("KST 자정 경계: UTC로는 전날이어도 KST 날짜가 기준일", () => {
    // 2027-01-14T15:00Z = 1/15 00:00 KST
    const p = computeFirstPeriod(new Date("2027-01-14T15:00:00Z"));
    expect(p.anchorDay).toBe(15);
    expect(formatKstDate(p.nextBillingDate)).toBe("2027-02-15");
    // 1분 전은 1/14
    expect(computeFirstPeriod(new Date("2027-01-14T14:59:00Z")).anchorDay).toBe(14);
  });

  it("말일·결제일 보조 함수", () => {
    expect(lastDayOfMonth(2027, 2)).toBe(28);
    expect(lastDayOfMonth(2028, 2)).toBe(29);
    expect(billingDateInMonth(2027, 4, 31)).toEqual({ year: 2027, month: 4, day: 30 });
    expect(formatKstDate(billingDateForPeriodEnd(kst("2027-02-16T00:00")))).toBe("2027-02-15");
  });
});
