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
