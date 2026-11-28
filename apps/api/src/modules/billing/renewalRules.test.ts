import { describe, expect, it } from "vitest";
import { kst } from "../../test-support/billingFixtures";
import { computeFirstPeriod } from "./billingPeriod";
import { isRenewalDue, kstDateOf, lastDayOf, nextPeriodEnd, renewalOrderId } from "./renewalRules";
import { isValidOrderId } from "./tokens";

describe("nextPeriodEnd — 갱신 기간 연속(L1 §5.2)", () => {
  it("1/15 구독: 2/16 → 3/16 → 4/16", () => {
    const first = computeFirstPeriod(kst("2027-01-15T14:00"));
    expect(first.periodEnd).toEqual(kst("2027-02-16T00:00"));
    const second = nextPeriodEnd(first.periodEnd, first.anchorDay);
    expect(second).toEqual(kst("2027-03-16T00:00"));
    expect(nextPeriodEnd(second, first.anchorDay)).toEqual(kst("2027-04-16T00:00"));
  });

  it("1/31 구독: 2/28 → 3/31 → 4/30 → 5/31(말일 뒤 기준일 복원)", () => {
    const first = computeFirstPeriod(kst("2027-01-31T09:00"));
    expect(first.periodEnd).toEqual(kst("2027-03-01T00:00"));
    const ends = [first.periodEnd];
    for (let i = 0; i < 3; i += 1) ends.push(nextPeriodEnd(ends[ends.length - 1] ?? first.periodEnd, 31));
    expect(ends.map(lastDayOf)).toEqual(["2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31"]);
  });

  it("윤년 2028: 1/31 → 2/29 → 3/31, 3/30 구독: 4/30 → 5/30", () => {
    const leap = computeFirstPeriod(kst("2028-01-31T09:00"));
    expect(lastDayOf(leap.periodEnd)).toBe("2028-02-29");
    expect(lastDayOf(nextPeriodEnd(leap.periodEnd, 31))).toBe("2028-03-31");
    const march = computeFirstPeriod(kst("2027-03-30T10:00"));
    expect(lastDayOf(march.periodEnd)).toBe("2027-04-30");
    expect(lastDayOf(nextPeriodEnd(march.periodEnd, 30))).toBe("2027-05-30");
  });

  it("12월 → 다음 해 1월", () => {
    expect(nextPeriodEnd(kst("2027-12-16T00:00"), 15)).toEqual(kst("2028-01-16T00:00"));
  });
});

describe("isRenewalDue — 결제일 03:00부터, 기간 안", () => {
  const nextBillingAt = kst("2027-02-15T00:00");
  const end = kst("2027-02-16T00:00");
  it.each([
    ["2027-02-15T02:59", false],
    ["2027-02-15T03:00", true],
    ["2027-02-15T23:59", true],
    ["2027-02-16T00:00", false],
  ])("%s → %s", (at, expected) => {
    expect(isRenewalDue(nextBillingAt, end, kst(at))).toBe(expected);
  });
});

describe("renewalOrderId", () => {
  it("pq_n_<32 hex>_<기간 시작 KST 날짜> = 46자, 토스 규칙 통과, 결정적", () => {
    const id = renewalOrderId("1234abcd-0000-4000-8000-00000000abcd", kst("2027-02-16T00:00"));
    expect(id).toBe("pq_n_1234abcd00004000800000000000abcd_20270216");
    expect(id).toHaveLength(46);
    expect(isValidOrderId(id)).toBe(true);
    expect(isValidOrderId(`${id}_2`)).toBe(true);
    expect(renewalOrderId("1234abcd-0000-4000-8000-00000000abcd", kst("2027-02-16T00:00"))).toBe(id);
  });

  it("uuid가 아니면 예외", () => {
    expect(() => renewalOrderId("not-a-uuid", kst("2027-02-16T00:00"))).toThrow();
  });
});

describe("DN-3 마지막 이용일", () => {
  it("period_end 2/16 00:00 → 마지막 날 2/15, 시각의 KST 날짜", () => {
    expect(lastDayOf(kst("2027-02-16T00:00"))).toBe("2027-02-15");
    expect(kstDateOf(kst("2027-01-15T23:59"))).toBe("2027-01-15");
    expect(kstDateOf(kst("2027-01-16T00:00"))).toBe("2027-01-16");
  });
});
