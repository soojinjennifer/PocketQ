import type { GuardianConsentStatus, GuardianRelation } from "shared-types";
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

/**
 * 보호자 관계 짧은 표기(BILL-5B 보호자 행 "김*희 (모)"). 법정대리인은 "법정대리인"(Q-17 오너 확정 2026-12-09).
 * 서버 응답 값은 런타임 검사 없이 들어오므로 `unknown`을 받아 허용 값이 아니면 null(그 표기만 생략).
 */
const RELATION_SHORT_LABEL: Record<GuardianRelation, string> = {
  father: "부",
  mother: "모",
  legal_guardian: "법정대리인",
};

function isGuardianRelation(value: unknown): value is GuardianRelation {
  return value === "father" || value === "mother" || value === "legal_guardian";
}

export function relationShortLabel(relation: unknown): string | null {
  return isGuardianRelation(relation) ? RELATION_SHORT_LABEL[relation] : null;
}
