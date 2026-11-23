/**
 * KST(UTC+9, 서머타임 없음) 날짜·시각 계산. 서버 TZ 환경변수와 무관하게 같은 결과가 나오도록 고정 +9시간을 더한 뒤
 * `getUTC*`만 쓴다(`toLocaleString`·`getHours` 등 로컬 시간대 의존 API를 쓰지 않는다).
 */
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface KstParts {
  year: number;
  /** 1~12 */
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  millisecond: number;
}

export function kstParts(date: Date): KstParts {
  const shifted = new Date(date.getTime() + KST_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
    millisecond: shifted.getUTCMilliseconds(),
  };
}

/** KST 달력 날짜의 일련번호(1970-01-01 KST = 0). 두 값의 차가 KST 달력 날짜 차이다. */
export function kstDayNumber(date: Date): number {
  return Math.floor((date.getTime() + KST_OFFSET_MS) / DAY_MS);
}

/** KST 00:00:00.000 정각인지. */
export function isKstMidnight(date: Date): boolean {
  const p = kstParts(date);
  return p.hour === 0 && p.minute === 0 && p.second === 0 && p.millisecond === 0;
}

/** KST "HH:MM"(0 채움). */
export function formatKstHourMinute(date: Date): string {
  const p = kstParts(date);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

/** KST "M월 D일"(0 채움 없음). */
export function formatKstMonthDay(date: Date): string {
  const p = kstParts(date);
  return `${p.month}월 ${p.day}일`;
}
