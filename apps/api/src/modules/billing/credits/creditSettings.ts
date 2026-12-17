/**
 * 선불 크레딧 설정(C1) — `billing_settings`의 크레딧 컬럼(`supabase/migrations/20270126000000_billing_credits.sql`).
 * 기본값은 마이그레이션 기본값과 같다. 컬럼이 없거나(SQL 적용 전) 읽지 못하면 이 값(스위치 off)을 쓴다.
 */
export interface CreditSettings {
  /** 크레딧 스위치. false면 크레딧 판정·차감·잔액 조회를 하지 않는다(기존 동작과 같다). */
  enabled: boolean;
  /** 문제 1개당 차감 크레딧(DC-0). */
  creditsPerProblem: number;
  /** 1크레딧 = 몇 원(DC-0). */
  wonPerCredit: number;
  /** 예약(hold) 유효 시간(초). 지나면 10분 tick이 반환한다. */
  holdTtlSeconds: number;
  /** 문제당 후속 질문 상한(DC-3). null이면 제한 없음. 선불 모드에만 적용. */
  chatLimitPerProblem: number | null;
  /** 차감 없는 인식·줄 인식 하루 상한(DC-4, KST 하루). null이면 제한 없음. 선불 모드에만 적용. */
  unchargedPrecallDailyLimit: number | null;
}

export const DEFAULT_CREDIT_SETTINGS: Readonly<CreditSettings> = Object.freeze({
  enabled: false,
  creditsPerProblem: 10,
  wonPerCredit: 100,
  holdTtlSeconds: 1800,
  chatLimitPerProblem: null,
  unchargedPrecallDailyLimit: null,
});
