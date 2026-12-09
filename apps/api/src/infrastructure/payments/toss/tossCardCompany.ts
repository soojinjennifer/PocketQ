/**
 * 토스페이먼츠 카드사(발급사) 코드 → 화면용 짧은 카드사 이름.
 *
 * 출처: https://docs.tosspayments.com/codes/org-codes ("카드사 코드", 2026-12-09 확인).
 * 응답의 `card.issuerCode`(발급사)·`card.acquirerCode`(매입사)는 항상 두 자리 코드다.
 * 빌링키 발급 응답에 최상위 `cardCompany`가 비어 오는 경우(테스트 키에서 실제 확인, 2026-12-09)
 * `card.issuerCode`를 이 표로 바꿔 카드사 이름을 채운다.
 *
 * 표기: Figma 카드 표기("신한 ****1234")처럼 짧은 한글 이름. 한글 이름이 없는 BC·AMEX·JCB는 영문 그대로.
 * 33(우리BC)·W1(우리카드)은 둘 다 "우리"로 보인다.
 * 표에 없는 코드는 null — 이름을 지어내지 않는다.
 *
 * 같은 표가 `supabase/migrations/20270119000000_billing_card_company_backfill.sql`(기존 행 백필)에도 있다. 바꾸면 함께 바꾼다.
 */
const CARD_COMPANY_BY_ISSUER_CODE: ReadonlyMap<string, string> = new Map([
  // 국내
  ["3K", "기업비씨"],
  ["46", "광주"],
  ["71", "롯데"],
  ["30", "산업"],
  ["31", "BC"],
  ["51", "삼성"],
  ["38", "새마을"],
  ["41", "신한"],
  ["62", "신협"],
  ["36", "씨티"],
  ["33", "우리"],
  ["W1", "우리"],
  ["37", "우체국"],
  ["39", "저축"],
  ["35", "전북"],
  ["42", "제주"],
  ["15", "카카오뱅크"],
  ["3A", "케이뱅크"],
  ["24", "토스뱅크"],
  ["21", "하나"],
  ["61", "현대"],
  ["11", "국민"],
  ["91", "농협"],
  ["34", "수협"],
  // 해외
  ["6D", "다이너스"],
  ["4M", "마스터"],
  ["3C", "유니온페이"],
  ["7A", "AMEX"],
  ["4J", "JCB"],
  ["4V", "비자"],
]);

/** 토스 카드사 코드 → 짧은 카드사 이름. 문자열이 아니거나 표에 없으면 null. */
export function cardCompanyFromIssuerCode(code: unknown): string | null {
  if (typeof code !== "string") return null;
  return CARD_COMPANY_BY_ISSUER_CODE.get(code) ?? null;
}

/** 테스트용: 표 전체(코드, 이름) 목록. */
export function listTossCardCompanyCodes(): ReadonlyArray<readonly [string, string]> {
  return [...CARD_COMPANY_BY_ISSUER_CODE.entries()];
}
