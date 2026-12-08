import type { GuardianConsentStatus } from "shared-types";
import { formatKstMonthDay } from "../../shared/lib/format/billingFormat";

/** 학생 화면의 보호자 동의 상태 글자(설정 "보호자 동의 상태" 행·구독 관리 "보호자 동의" 행). */
export const GUARDIAN_STATUS_LABEL: Record<GuardianConsentStatus, string> = {
  none: "요청 전",
  pending: "대기",
  approved: "완료",
  declined: "거절",
  expired: "만료",
  revoked: "철회",
};

/**
 * "보호자 동의" 정보 행 값 — 상태 · 보호자 이름(마스킹) · 결정 일시(KST "M월 D일"), 없는 값은 건너뛴다(L1 §4.4).
 * 구독 관리(BILL-8A)·구독 결제(BILL-3A/3B) 현재 플랜 카드가 같이 쓴다. 날짜는 서버 값의 형식만 바꾼다.
 */
export function guardianSummaryLabel(guardian: {
  status: GuardianConsentStatus;
  nameMasked?: string | null;
  decidedAt?: string | null;
}): string {
  return [
    GUARDIAN_STATUS_LABEL[guardian.status],
    guardian.nameMasked,
    guardian.decidedAt ? formatKstMonthDay(guardian.decidedAt) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}
