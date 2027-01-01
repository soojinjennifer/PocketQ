/**
 * 유료서비스 출시·약관 v1.2·개인정보처리방침 v1.1 개정의 공용 문구·주소.
 *
 * 개정 고지(`features/notice`, NOTICE-1)와 가입 동의 행(`features/auth`)이 함께 쓰는 값만 여기 둔다(feature 간 직접 참조 금지,
 * `.claude/rules/frontend.md` §1). 일정 기준은 `docs/legal/POLICY_2026-12.md` §7 — 신규 유료 상품은 2026-12-30부터 구매 계약에,
 * 기존 회원의 중요한 일반 약관 변경은 2027-01-22부터 적용한다. 고지는 동의가 아니다.
 */

/**
 * 개정 요약(팝업 안내 상자). `docs/legal/NOTICE_2026-12-22.md` §1의 주요 내용 1~5를 줄였다. 번호는 화면이 `<ol>`로 붙이므로 문구에 넣지 않는다.
 * 결정 필요: Figma NOTICE-1A 카드 `595:1268`은 두 줄짜리라 번호 목록 배치는 프레임이 없다(2026-12-23 오너 요청: 번호 목록·"합니다"체). 진단 결과 저장 줄은 2026-12-23에 더했다(여섯 줄).
 */
export const LEGAL_REVISION_SUMMARY_LINES: readonly string[] = [
  "Basic 월 27,000원과 앞으로 제공할 크레딧 충전 상품의 이용·결제 조건을 안내합니다.",
  "Basic 중도해지·미사용 환불과 미사용 유상 크레딧 환불 절차를 마련합니다. 별도 환불 수수료는 없습니다.",
  "미성년자 결제에는 법정대리인 동의 절차를 적용하고, 만 19세 미만 회원의 충전을 시작하는 날부터 보호자 본인확인을 코리아포트원과 KG이니시스에 위탁합니다.",
  "개인정보 처리 목적·보유 기간·위탁·국외 이전 내용을 구체적으로 안내합니다.",
  "2026년 12월 30일부터 '봐 주세요' 진단 결과를 저장해 오답노트로 모아 보여 드립니다.",
  "만 14세 미만 가입은 2027년 1월 15일부터 법정대리인 동의·확인 절차를 거쳐 제공할 예정입니다.",
];

/** 이용약관 신구 대조(비교) 페이지. */
export const TERMS_CHANGES_HREF = "/terms-v1.2-changes.html";

/** 개인정보처리방침 변경 요약(비교) 페이지. */
export const PRIVACY_CHANGES_HREF = "/privacy-v1.1-changes.html";

/** 개정 이용약관 전문. */
export const TERMS_REVISED_HREF = "/terms-v1.2.html";

/** 개정 개인정보처리방침 전문. */
export const PRIVACY_REVISED_HREF = "/privacy-v1.1.html";

/** 개정 이용약관 버전 표기(개정본 동의 행). */
export const TERMS_REVISION_LABEL = "v1.2";

/** 개정 개인정보처리방침 버전 표기(개정본 동의 행). */
export const PRIVACY_REVISION_LABEL = "v1.1";
