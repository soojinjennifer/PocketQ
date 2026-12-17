/**
 * 약관 v1.2·개인정보처리방침 v1.1 개정(2026-12-30 시행)의 공용 문구·주소.
 *
 * 고지 팝업(`features/notice`, NOTICE-1)과 재동의 게이트(`features/auth`, AUTH-12)가 같은 요약을 보여준다. feature 간 직접 참조를
 * 금지하므로(`.claude/rules/frontend.md` §1) 두 곳이 함께 쓰는 값만 여기 둔다. 문구 출처는 Figma NOTICE-1A 팝업 카드 `595:1268`.
 */

/** 개정 요약 두 줄. 맨 앞 "· "는 글자 그대로다(목록 기호 아님). */
export const LEGAL_REVISION_SUMMARY_LINES: readonly string[] = [
  "· 월정액 Basic과 선불 충전의 요금, 환불 기준을 정했어요.",
  "· 결제 정보와 보호자 정보를 처리하는 내용을 더했어요.",
];

/** 이용약관 신구 대조(비교) 페이지. */
export const TERMS_CHANGES_HREF = "/terms-v1.2-changes.html";

/** 개인정보처리방침 신구 대조(비교) 페이지. */
export const PRIVACY_CHANGES_HREF = "/privacy-v1.1-changes.html";

/** 개정 이용약관 버전 표기(동의 행·재동의 설명). */
export const TERMS_REVISION_LABEL = "v1.2";

/** 개정 개인정보처리방침 버전 표기(동의 행·재동의 설명). */
export const PRIVACY_REVISION_LABEL = "v1.1";
