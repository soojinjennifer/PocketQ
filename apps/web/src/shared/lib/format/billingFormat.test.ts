import { describe, expect, it } from "vitest";
import {
  formatDotDate,
  formatKstMonthDay,
  formatKstMonthDayTime,
  formatMonthDay,
  formatPeriod,
  formatYmd,
  toDotDate,
} from "./billingFormat";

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

  it("toDotDate: YYYY-MM-DD → YYYY.MM.DD, 문자열이 아니거나 형식이 다르면 null", () => {
    expect(toDotDate("2026-12-01")).toBe("2026.12.01");
    expect(toDotDate("2027-01-30")).toBe("2027.01.30");
    for (const bad of [null, undefined, "", "2026-12-1", "2026.12.01", "2026-12-01T00:00:00Z", 20261201, {}]) {
      expect(toDotDate(bad)).toBeNull();
    }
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

  it("formatKstMonthDayTime: ISO 시각 → KST 'M월 D일 HH:MM'(24시간제, 연도 없음, 계산 없음)", () => {
    expect(formatKstMonthDayTime("2027-01-30T05:05:00.000Z")).toBe("1월 30일 14:05");
    // KST 00:00 정각 = 직전 날 + "자정"(DA7-1, M-1). 1/30 00:00 KST → "1월 29일 자정".
    expect(formatKstMonthDayTime("2027-01-29T15:00:00.000Z")).toBe("1월 29일 자정");
    // 월·연 경계도 직전 날짜(1/1 00:00 KST → 12월 31일 자정).
    expect(formatKstMonthDayTime("2026-12-31T15:00:00.000Z")).toBe("12월 31일 자정");
    // 자정이 아니면 그대로(00:01, 초 단위가 있는 00:00도 "00:00").
    expect(formatKstMonthDayTime("2027-01-29T15:01:00.000Z")).toBe("1월 30일 00:01");
    expect(formatKstMonthDayTime("2027-01-29T15:00:30.000Z")).toBe("1월 30일 00:00");
    expect(formatKstMonthDayTime("2026-12-31T12:30:00.000Z")).toBe("12월 31일 21:30");
    expect(formatKstMonthDayTime("bad")).toBe("bad");
  });

  it("formatYmd(기존)는 그대로", () => {
    expect(formatYmd("2027-01-30")).toBe("2027년 1월 30일");
  });
});
