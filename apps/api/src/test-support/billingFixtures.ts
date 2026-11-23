import { DEFAULT_BILLING_SETTINGS, type BillingSettings } from "../modules/billing/billingSettings";

/** 테스트 전용: KST 시각 문자열("2026-12-30T09:00" 또는 초 포함)을 Date로. */
export function kst(local: string): Date {
  const withSeconds = local.length === 16 ? `${local}:00` : local;
  return new Date(`${withSeconds}+09:00`);
}

/** 유료 전환 스위치를 켠 설정(12/29 최종 점검 뒤 운영 값). */
export const PAID_SETTINGS: BillingSettings = { ...DEFAULT_BILLING_SETTINGS, paidModeEnabled: true };
