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
