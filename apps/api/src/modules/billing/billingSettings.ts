/**
 * `billing_settings` 1행의 코드 표현과 기본값(L1_BILLING §7.1).
 * 기본값은 `supabase/migrations/20261124000000_billing_phase1_schema.sql`의 초기 insert와 같다 — 테이블이 아직 없거나
 * 읽지 못할 때 쓴다. 한쪽을 바꾸면 다른 쪽도 바꾼다.
 */
export interface BillingSettings {
  openPromoStartAt: Date;
  /** 반열린 구간 끝. 이 시각 정각에는 이미 무료 운영이 끝났다. */
  openPromoEndAt: Date;
  /** 유료 전환 스위치. false면 기간과 관계없이 모두 open_promo로 판정한다. */
  paidModeEnabled: boolean;
  trialDays: number;
  /** 약관 v1.0 가입자 경과 조치 일수. */
  legacyTrialDays: number;
  /** 약관 v1.1 시행 시각. 이 시각 전 가입자는 legacyTrialDays를 받는다. */
  trial7dEffectiveAt: Date;
  appleIapEnabled: boolean;
}

export const DEFAULT_BILLING_SETTINGS: Readonly<BillingSettings> = Object.freeze({
  openPromoStartAt: new Date("2026-11-02T00:00:00+09:00"),
  openPromoEndAt: new Date("2026-12-30T00:00:00+09:00"),
  paidModeEnabled: false,
  trialDays: 7,
  legacyTrialDays: 30,
  trial7dEffectiveAt: new Date("2026-10-29T00:00:00+09:00"),
  appleIapEnabled: false,
});

const HOUR_MS = 60 * 60 * 1000;

export type TrialSource = "terms_v1_30d" | "signup_7d";

/**
 * 가입 시각으로 체험 종료 시각을 계산한다. **가입 트리거 `handle_new_user`(위 마이그레이션)와 같은 규칙**이다:
 * 가입 시각 < 약관 v1.1 시행 시각이면 legacyTrialDays × 24시간(terms_v1_30d), 아니면 trialDays × 24시간(signup_7d).
 * profiles 행이 없는 회원(트리거 적용 전 가입·백필 전)의 판정에 쓴다.
 */
export function trialEndForSignup(
  createdAt: Date,
  settings: Pick<BillingSettings, "trialDays" | "legacyTrialDays" | "trial7dEffectiveAt">,
): { trialEndsAt: Date; source: TrialSource } {
  const legacy = createdAt.getTime() < settings.trial7dEffectiveAt.getTime();
  const days = legacy ? settings.legacyTrialDays : settings.trialDays;
  return {
    trialEndsAt: new Date(createdAt.getTime() + days * 24 * HOUR_MS),
    source: legacy ? "terms_v1_30d" : "signup_7d",
  };
}
