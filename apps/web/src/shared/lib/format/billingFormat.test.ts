import { describe, expect, it } from "vitest";
import { formatDotDate, formatKstMonthDay, formatMonthDay, formatPeriod, formatYmd } from "./billingFormat";

describe("billingFormat (결제 Phase 3 — 형식만 바꾸고 날짜를 계산하지 않는다)", () => {
  it("formatMonthDay: YYYY-MM-DD → M월 D일, 형식이 다르면 원문", () => {
    expect(formatMonthDay("2027-01-29")).toBe("1월 29일");
    expect(formatMonthDay("2026-12-01")).toBe("12월 1일");
    expect(formatMonthDay("내일")).toBe("내일");
  });

  it("formatDotDate: YYYY-MM-DD → YYYY.MM.DD", () => {
    expect(formatDotDate("2026-12-30")).toBe("2026.12.30");
    expect(formatDotDate("x")).toBe("x");
  });

  it("formatPeriod: 시작·마지막 날(포함)을 그대로 'M.D ~ M.D'로", () => {
    expect(formatPeriod("2026-12-30", "2027-01-29")).toBe("12.30 ~ 1.29");
    expect(formatPeriod("2027-01-30", "2027-02-28")).toBe("1.30 ~ 2.28");
  });

  it("formatKstMonthDay: ISO 시각을 KST 날짜로(UTC 15시 이후는 다음 날)", () => {
    expect(formatKstMonthDay("2027-01-29T15:00:00.000Z")).toBe("1월 30일");
    expect(formatKstMonthDay("2026-12-30T01:00:00.000Z")).toBe("12월 30일");
    expect(formatKstMonthDay("bad")).toBe("bad");
  });

  it("formatYmd(기존)는 그대로", () => {
    expect(formatYmd("2027-01-30")).toBe("2027년 1월 30일");
  });
});
