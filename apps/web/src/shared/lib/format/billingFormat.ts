/**
 * 결제 화면 표시 형식(계산 아님). 금액·날짜 값은 모두 서버가 준 그대로이고, 여기서는 글자 모양만 바꾼다(F13, L1 §4.1
 * "화면은 날짜를 계산하지 않는다").
 */

/** 27000 → "27,000" */
export function formatWon(amount: number): string {
  return amount.toLocaleString("ko-KR");
}

/** 서버 "YYYY-MM-DD"(이미 KST 날짜) → "2026년 12월 1일". 형식이 다르면 원문 그대로. */
export function formatYmd(ymd: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!match) return ymd;
  return `${match[1]}년 ${Number(match[2])}월 ${Number(match[3])}일`;
}

const KST_DATE_TIME = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul",
  year: "numeric",
  month: "long",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** ISO 시각(동의 일시·링크 만료 등 "그 시각" 자체) → KST "2026년 12월 1일 09:00". 잘못된 값이면 원문 그대로. */
export function formatKstDateTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : KST_DATE_TIME.format(date);
}

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 서버 "YYYY-MM-DD" → "1월 29일"(결제 Phase 3 — 이용 가능 마지막 날·해지 확인 문구). 형식이 다르면 원문 그대로. */
export function formatMonthDay(ymd: string): string {
  const match = YMD.exec(ymd);
  if (!match) return ymd;
  return `${Number(match[2])}월 ${Number(match[3])}일`;
}

/** 서버 "YYYY-MM-DD" → "2026.12.30"(결제 내역 결제일 열, Figma `491:341`). 형식이 다르면 원문 그대로. */
export function formatDotDate(ymd: string): string {
  const match = YMD.exec(ymd);
  if (!match) return ymd;
  return `${match[1]}.${match[2]}.${match[3]}`;
}

/**
 * 서버 "YYYY-MM-DD" → "2026.12.01"(설정 BILL-10C "결제 내역·청구서" 행 값 "다음 결제일 2026.12.01", Figma `507:3368`).
 * `formatDotDate`와 달리 문자열이 아니거나 형식이 다르면 원문 대신 null — 호출 측이 값 없이 그린다.
 */
export function toDotDate(value: unknown): string | null {
  return typeof value === "string" && YMD.test(value) ? formatDotDate(value) : null;
}

function shortMonthDay(ymd: string): string {
  const match = YMD.exec(ymd);
  if (!match) return ymd;
  return `${Number(match[2])}.${Number(match[3])}`;
}

/**
 * 이용 기간 시작·마지막 날(둘 다 서버 KST 날짜, 마지막 날 포함) → "12.30 ~ 1.29"(결제 내역 이용 기간 열).
 * 마지막 날은 서버 `periodLastDay` 그대로 — 하루를 빼는 계산을 하지 않는다(DN-3).
 */
export function formatPeriod(startYmd: string, lastDayYmd: string): string {
  return `${shortMonthDay(startYmd)} ~ ${shortMonthDay(lastDayYmd)}`;
}

const KST_MONTH_DAY = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul",
  month: "long",
  day: "numeric",
});

/** ISO 시각("그 시각" 자체 — 보호자 동의 일시 등) → KST "12월 30일". 잘못된 값이면 원문 그대로. */
export function formatKstMonthDay(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : KST_MONTH_DAY.format(date);
}

const KST_MONTH_DAY_TIME = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul",
  month: "long",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/**
 * ISO 시각(이용 기간 끝 등 "그 시각" 자체) → KST "1월 30일 14:05"(결제 3A — Apple 해지 예약 "M월 D일 HH:MM까지 이용 가능", L1 §4.4).
 * KST 00:00 정각이면 "00:00" 대신 L1 §4.1 관례대로 그 직전(−1ms) 날짜 + "자정"으로 쓴다(DA7-1 확정, 설계 사후 검수 M-1).
 * 예: `2027-01-29T15:00:00Z`(1/30 00:00 KST) → "1월 29일 자정". 표기를 위한 형식 변환일 뿐 이용 기간 값은 바꾸지 않는다. 잘못된 값이면 원문 그대로.
 */
export function formatKstMonthDayTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const parts = KST_MONTH_DAY_TIME.formatToParts(date);
  const hour = parts.find((part) => part.type === "hour")?.value;
  const minute = parts.find((part) => part.type === "minute")?.value;
  if (hour === "00" && minute === "00" && date.getUTCSeconds() === 0 && date.getUTCMilliseconds() === 0) {
    return `${KST_MONTH_DAY.format(new Date(date.getTime() - 1))} 자정`;
  }
  return KST_MONTH_DAY_TIME.format(date);
}

const KST_DOT_DATE_TIME_PARTS = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Seoul",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** ISO 시각 → KST "2026.12.22 14:05"(크레딧 사용 내역 일시). 잘못된 값이면 원문 그대로. */
export function formatKstDotDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const part = (type: Intl.DateTimeFormatPartTypes) => KST_DOT_DATE_TIME_PARTS.formatToParts(date).find((p) => p.type === type)?.value ?? "";
  return `${part("year")}.${part("month")}.${part("day")} ${part("hour")}:${part("minute")}`;
}
