import type { GuardianConsentStatus } from "shared-types";

/** 학생 화면의 보호자 동의 상태 글자(설정 "보호자 동의 상태" 행·구독 관리 "보호자 동의" 행). */
export const GUARDIAN_STATUS_LABEL: Record<GuardianConsentStatus, string> = {
  none: "요청 전",
  pending: "대기",
  approved: "완료",
  declined: "거절",
  expired: "만료",
  revoked: "철회",
};
