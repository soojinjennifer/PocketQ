import { describe, expect, it } from "vitest";
import { kst } from "../../test-support/billingFixtures";
import { computeFirstPeriod } from "./billingPeriod";
import { computeCycleRefund, computeTerminationQuote, fullRefundDeadline, quoteDriftTolerance, type BasicRefundCycle } from "./basicRefundRules";
import { nextPeriodEnd } from "./renewalRules";

function cycle(overrides: Partial<BasicRefundCycle> & Pick<BasicRefundCycle, "periodStart" | "periodEnd">): BasicRefundCycle {
  return { paidAt: overrides.periodStart, paidAmount: 27000, canceledAmount: 0, firstPaidUseAt: null, ...overrides };
}

/** 실제 첫 결제 규칙으로 만든 회차(결제 시각 = 기간 시작). */
function firstCycle(paidAtKst: string, extra: Partial<BasicRefundCycle> = {}): BasicRefundCycle {
  const paidAt = kst(paidAtKst);
  return cycle({ periodStart: paidAt, periodEnd: computeFirstPeriod(paidAt).periodEnd, paidAt, ...extra });
}

describe("fullRefundDeadline — 7일 경계(결제일 다음 날부터 7일째 24:00 KST)", () => {
  it("12/1 결제 → 12/9 00:00 KST(배타적 끝)", () => {
    expect(fullRefundDeadline(kst("2026-12-01T10:00"))).toEqual(kst("2026-12-09T00:00"));
  });
  it("결제일 00:00:00.000 결제와 23:59:59.999 결제는 같은 기한", () => {
    expect(fullRefundDeadline(kst("2026-12-01T00:00"))).toEqual(kst("2026-12-09T00:00"));
    expect(fullRefundDeadline(kst("2026-12-01T23:59:59.999"))).toEqual(kst("2026-12-09T00:00"));
  });
  it("KST 날짜 기준(UTC 날짜가 아니다): 12/1 23:30 UTC = 12/2 08:30 KST → 12/10 00:00 KST", () => {
    expect(fullRefundDeadline(new Date("2026-12-01T23:30:00Z"))).toEqual(kst("2026-12-10T00:00"));
  });
  it("월말·연말을 넘긴다", () => {
    expect(fullRefundDeadline(kst("2026-12-28T12:00"))).toEqual(kst("2027-01-05T00:00"));
    expect(fullRefundDeadline(kst("2028-02-25T12:00"))).toEqual(kst("2028-03-04T00:00")); // 윤년 2/29 포함
  });
});

describe("computeCycleRefund — 7일 미사용 전액", () => {
  const c = firstCycle("2026-12-01T10:00");

  it("7일째 23:59:59.999 KST 요청 + 미사용 → 전액", () => {
    const result = computeCycleRefund(c, kst("2026-12-08T23:59:59.999"));
    expect(result).toMatchObject({ amount: 27000, basis: "full_unused" });
  });

  it("8일째 00:00 KST 요청 → 비례(전액 아님)", () => {
    const result = computeCycleRefund(c, kst("2026-12-09T00:00"));
    expect(result.basis).toBe("prorated");
    expect(result.amount).toBeLessThan(27000);
  });

  it("7일 안이어도 그 회차에 유료 이용이 있으면 비례", () => {
    const used = { ...c, firstPaidUseAt: kst("2026-12-01T10:05") };
    const result = computeCycleRefund(used, kst("2026-12-01T10:10"));
    expect(result.basis).toBe("prorated");
    // 12/1 10:10 → 1/2 00:00 남음. 전체 12/1 10:00 → 1/2 00:00
    const total = (kst("2027-01-02T00:00").getTime() - kst("2026-12-01T10:00").getTime()) / 1000;
    const remaining = (kst("2027-01-02T00:00").getTime() - kst("2026-12-01T10:10").getTime()) / 1000;
    expect(result.totalSeconds).toBe(total);
    expect(result.remainingSeconds).toBe(remaining);
    expect(result.amount).toBe(Math.ceil((27000 * remaining) / total));
  });
});

describe("computeCycleRefund — 비례(실제 회차 길이)", () => {
  it("2월 회차(28일): 1/31 결제 → 3/1 00:00 끝, 정확히 절반 남으면 절반", () => {
    const paidAt = kst("2027-01-31T00:00");
    const c = cycle({ periodStart: paidAt, periodEnd: computeFirstPeriod(paidAt).periodEnd, paidAt, firstPaidUseAt: paidAt });
    expect(c.periodEnd).toEqual(kst("2027-03-01T00:00"));
    const mid = new Date((c.periodStart.getTime() + c.periodEnd.getTime()) / 2);
    const result = computeCycleRefund(c, mid);
    expect(result.totalSeconds).toBe(29 * 24 * 3600); // 1/31 00:00 → 3/1 00:00 = 29일
    expect(result.amount).toBe(13500);
  });

  it("윤년 2월: 2028-01-31 결제 → 2028-03-01 00:00(2/29 결제일)", () => {
    const paidAt = kst("2028-01-31T00:00");
    expect(computeFirstPeriod(paidAt).periodEnd).toEqual(kst("2028-03-01T00:00"));
    const c = cycle({ periodStart: paidAt, periodEnd: kst("2028-03-01T00:00"), paidAt, firstPaidUseAt: paidAt });
    const result = computeCycleRefund(c, kst("2028-02-29T00:00"));
    expect(result.totalSeconds).toBe(30 * 24 * 3600);
    expect(result.remainingSeconds).toBe(24 * 3600);
    expect(result.amount).toBe(Math.ceil(27000 / 30)); // 900
  });

  it("31일 회차(갱신): 12/2 00:00 → 1/2 00:00, 하루 남으면 ceil(27000/31)", () => {
    const start = kst("2026-12-02T00:00");
    const end = nextPeriodEnd(start, 1);
    expect(end).toEqual(kst("2027-01-02T00:00"));
    const c = cycle({ periodStart: start, periodEnd: end, paidAt: kst("2026-12-01T03:00"), firstPaidUseAt: kst("2026-12-02T09:00") });
    const result = computeCycleRefund(c, kst("2027-01-01T00:00"));
    expect(result.totalSeconds).toBe(31 * 24 * 3600);
    expect(result.amount).toBe(Math.ceil(27000 / 31)); // 871
  });

  it("원 미만은 올림(1초 남음 → 1원)", () => {
    const c = cycle({ periodStart: kst("2026-12-02T00:00"), periodEnd: kst("2027-01-02T00:00"), firstPaidUseAt: kst("2026-12-02T00:01") });
    expect(computeCycleRefund(c, kst("2027-01-01T23:59:59")).amount).toBe(1);
  });

  it("잔여 0초(기간 끝 이후 요청) → 0원, 음수 없음", () => {
    const c = cycle({ periodStart: kst("2026-12-02T00:00"), periodEnd: kst("2027-01-02T00:00"), firstPaidUseAt: kst("2026-12-02T00:01") });
    expect(computeCycleRefund(c, kst("2027-01-02T00:00"))).toMatchObject({ amount: 0, remainingSeconds: 0 });
    expect(computeCycleRefund(c, kst("2027-01-05T00:00"))).toMatchObject({ amount: 0, remainingSeconds: 0 });
  });

  it("아직 시작 전 회차(결제일 03:00 갱신 뒤 같은 날 해지) → 잔여 = 전체", () => {
    const c = cycle({ periodStart: kst("2027-01-02T00:00"), periodEnd: kst("2027-02-02T00:00"), paidAt: kst("2027-01-01T03:00"), firstPaidUseAt: kst("2027-01-01T05:00") });
    const result = computeCycleRefund(c, kst("2027-01-01T10:00"));
    expect(result.remainingSeconds).toBe(result.totalSeconds);
    expect(result.amount).toBe(27000);
  });
});

describe("computeCycleRefund — 상한(미환불액)", () => {
  it("이미 일부 환불된 회차: 전액 대상이어도 미환불액까지만", () => {
    const c = firstCycle("2026-12-01T10:00", { canceledAmount: 10000 });
    expect(computeCycleRefund(c, kst("2026-12-02T10:00"))).toMatchObject({ amount: 17000, basis: "full_unused", unrefunded: 17000 });
  });

  it("비례액이 미환불액보다 크면 미환불액", () => {
    const c = cycle({ periodStart: kst("2026-12-02T00:00"), periodEnd: kst("2027-01-02T00:00"), firstPaidUseAt: kst("2026-12-02T01:00"), canceledAmount: 26000 });
    expect(computeCycleRefund(c, kst("2026-12-03T00:00")).amount).toBe(1000);
  });

  it("전부 환불된 회차 → 0원", () => {
    const c = firstCycle("2026-12-01T10:00", { canceledAmount: 27000 });
    expect(computeCycleRefund(c, kst("2026-12-02T10:00")).amount).toBe(0);
  });

  it("실결제금액(승인 금액)을 쓴다", () => {
    const c = firstCycle("2026-12-01T10:00", { paidAmount: 24300 });
    expect(computeCycleRefund(c, kst("2026-12-02T10:00")).amount).toBe(24300);
  });
});

describe("computeTerminationQuote", () => {
  it("갱신 결제 뒤 같은 날 해지: 지금 회차 잔여(비례) + 다음 회차 전액(7일 안·미사용)", () => {
    const current = cycle({ periodStart: kst("2026-12-02T00:00"), periodEnd: kst("2027-01-02T00:00"), paidAt: kst("2026-12-01T03:00"), firstPaidUseAt: kst("2026-12-02T09:00") });
    const next = cycle({ periodStart: kst("2027-01-02T00:00"), periodEnd: kst("2027-02-02T00:00"), paidAt: kst("2027-01-01T03:00") });
    const now = kst("2027-01-01T12:00");
    const quote = computeTerminationQuote([next, current], now);
    expect(quote.cycles.map((c) => c.basis)).toEqual(["prorated", "full_unused"]);
    expect(quote.basis).toBe("prorated");
    expect(quote.amount).toBe(Math.ceil((27000 * 12 * 3600) / (31 * 24 * 3600)) + 27000);
    expect(quote.cycleEnd).toEqual(kst("2027-02-02T00:00"));
  });

  it("끝난 회차는 빼고, 대상이 없으면 0원·basis null", () => {
    const old = cycle({ periodStart: kst("2026-11-02T00:00"), periodEnd: kst("2026-12-02T00:00") });
    expect(computeTerminationQuote([old], kst("2026-12-05T00:00"))).toMatchObject({ amount: 0, basis: null, cycleEnd: null, cycles: [] });
  });

  it("한 회차·7일 안·미사용 → full_unused", () => {
    const quote = computeTerminationQuote([firstCycle("2026-12-01T10:00")], kst("2026-12-03T10:00"));
    expect(quote).toMatchObject({ amount: 27000, basis: "full_unused" });
  });
});

describe("quoteDriftTolerance(견적 허용 차이 = 비례 회차 10분어치)", () => {
  const start = kst("2027-01-15T00:00");
  const end = kst("2027-02-15T00:00"); // 31일

  it("비례 회차는 ceil(결제액 × 600 / 회차 초)", () => {
    const used = cycle({ periodStart: start, periodEnd: end, firstPaidUseAt: kst("2027-01-16T00:00") });
    expect(quoteDriftTolerance([used], kst("2027-01-20T00:00"))).toBe(Math.ceil((27000 * 600) / (31 * 86400)));
  });

  it("전액(7일 안 미사용) 회차·끝난 회차는 0", () => {
    expect(quoteDriftTolerance([cycle({ periodStart: start, periodEnd: end })], kst("2027-01-17T00:00"))).toBe(0);
    expect(quoteDriftTolerance([cycle({ periodStart: start, periodEnd: end, firstPaidUseAt: start })], kst("2027-02-15T00:00"))).toBe(0);
  });
});
