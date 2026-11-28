/**
 * 토스 호출 타임아웃(결제 3-2a T1). 어댑터(`tossHttpClient.ts`)와 시간 예산을 계산하는 서비스(갱신 tick)가 함께 쓴다.
 * 토스 문서: 자동결제 승인·`/v1/transactions`는 최대 60초가 걸린다.
 */
/** POST(승인·취소·발급)·DELETE·거래 조회 타임아웃. */
export const TOSS_LONG_TIMEOUT_MS = 65_000;
/** GET 결제 조회 타임아웃. */
export const TOSS_LOOKUP_TIMEOUT_MS = 30_000;
