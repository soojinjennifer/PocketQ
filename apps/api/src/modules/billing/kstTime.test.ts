import { describe, expect, it } from "vitest";
import { formatKstHourMinute, formatKstMonthDay, isKstMidnight, kstDayNumber, kstParts } from "./kstTime";

describe("kstTime", () => {
  it("UTC 15:00은 KST 다음 날 00:00이다(날짜 경계)", () => {
    const date = new Date("2026-12-29T15:00:00Z");
    expect(kstParts(date)).toMatchObject({ year: 2026, month: 12, day: 30, hour: 0, minute: 0 });
    expect(isKstMidnight(date)).toBe(true);
    expect(kstDayNumber(date) - kstDayNumber(new Date("2026-12-29T14:59:59.999Z"))).toBe(1);
  });

  it("연도를 넘긴다", () => {
    const date = new Date("2026-12-31T15:30:00Z");
    expect(kstParts(date)).toMatchObject({ year: 2027, month: 1, day: 1, hour: 0, minute: 30 });
    expect(formatKstMonthDay(date)).toBe("1월 1일");
    expect(isKstMidnight(date)).toBe(false);
  });

  it("HH:MM은 0을 채우고 M월 D일은 채우지 않는다", () => {
    const date = new Date("2026-03-04T23:05:00Z"); // KST 3/5 08:05
    expect(formatKstHourMinute(date)).toBe("08:05");
    expect(formatKstMonthDay(date)).toBe("3월 5일");
  });

  it("1ms라도 지나면 자정이 아니다", () => {
    expect(isKstMidnight(new Date("2026-12-29T15:00:00.001Z"))).toBe(false);
  });
});
