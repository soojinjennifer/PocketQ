/**
 * 약관·개인정보처리방침 개정 고지 상수(NOTICE-1, `docs/PRD_WHYMATH.md` §4.14, `.omc/plans/notice_plan.md`).
 *
 * 서버 공지(NOTICE-2)가 생기기 전까지 고지 내용·기간은 이 상수가 유일한 기준이다. 고지 기록(BILL-12)은
 * `noticeStartsAt`·`effectiveAt`과 배포 커밋·시각을 `docs/DEPLOYMENT.md`·L1 결제 PRD §9에 남긴다.
 *
 * 문구 출처: Figma NOTICE-1A 팝업 카드 `595:1268`(Solve `595:1253`·마이페이지 `595:1310`), NOTICE-1B 배너 `595:1500`,
 * 설정 메뉴 행 `595:1571`. 시행일(`effectiveAt`) 전후로 "시행돼요"/"시행되고 있어요", "시행"/"시행 중"이 바뀐다.
 *
 * 재동의(DN-10 변경, 2026-12-17 오너 결정 — 12/30 뒤 기존 회원 재동의)는 아직 구현하지 않는다. 붙일 자리:
 * `features/auth/signupConsent.ts`의 `CONSENT_POLICY_VERSION`을 올리고, 지금은 버전을 비교하지 않는 `hasSignupConsent`(D4,
 * 서버 `validation`의 `hasSignupConsentMetadata`와 같은 규칙)에 버전 비교를 더하면 `SignupConsentGate`가 기존 회원에게 다시
 * 동의를 받는다. 서버 판정도 함께 바꿔야 한다. 이 고지의 `effectiveAt` 이후에만 켠다.
 */

/** 시행일 전(`upcoming`)·시행일부터(`effective`) — 팝업 부제·배너 문구가 바뀐다. */
export type LegalNoticePhase = "upcoming" | "effective";

export interface LegalNoticeLink {
  label: string;
  href: string;
}

export interface LegalNotice {
  /** 고지 식별자. 확인 기록 키(`noticeAckStore`)의 일부다. */
  id: string;
  /** 고지 내용 버전. 올리면 확인한 사용자에게도 다시 뜬다. */
  version: number;
  /** 노출 시작(포함). KST 오프셋을 명시한 ISO 문자열. */
  noticeStartsAt: string;
  /** 시행 시각. 이 시각부터 시행 전 문구 → 시행 중 문구. */
  effectiveAt: string;
  /** 노출 끝(그 초까지 포함). 팝업·배너 모두 이 시각 뒤에는 뜨지 않는다. */
  endsAt: string;
  /** 팝업 제목(Title 2). */
  title: string;
  /** 팝업 부제(Body 17/22 secondary) — 시행 전후 문구. */
  subtitle: Readonly<Record<LegalNoticePhase, string>>;
  /** 팝업 안내 상자 줄. 맨 앞 "· "는 글자 그대로다(목록 기호 아님). */
  boxLines: readonly string[];
  /** 팝업 문서 링크 행(`MenuRow`, 새 탭). */
  links: readonly LegalNoticeLink[];
  /** 마이페이지 배너 문구 — 시행 전후. */
  banner: Readonly<Record<LegalNoticePhase, string>>;
  /** 설정 메뉴 행 라벨·값. */
  settingsLabel: string;
  settingsValue: string;
  /** 배너 "자세히 보기"·설정 메뉴 행이 여는 비교 페이지. */
  detailsHref: string;
}

/**
 * 개정 전문 주소. 12/22 법률 검토 뒤 `terms.html`/`privacy.html`을 개정본으로 바꾸기 전까지는 초안 사본을 가리킨다.
 * 바꾼 뒤에는 `/terms.html`·`/privacy.html`로 되돌린다.
 */
const TERMS_FULL_TEXT_HREF = "/terms-v1.2.html";
const PRIVACY_FULL_TEXT_HREF = "/privacy-v1.1.html";
const TERMS_CHANGES_HREF = "/terms-v1.2-changes.html";

export const TERMS_V1_2_NOTICE: LegalNotice = {
  id: "terms-v1.2",
  version: 1,
  noticeStartsAt: "2026-12-22T18:00:00+09:00",
  effectiveAt: "2026-12-30T00:00:00+09:00",
  endsAt: "2027-01-29T23:59:59+09:00",
  title: "이용약관·개인정보처리방침이 바뀌어요",
  subtitle: {
    upcoming: "2026년 12월 30일부터 새 이용약관(v1.2)과 개인정보처리방침(v1.1)이 시행돼요.",
    effective: "2026년 12월 30일부터 새 이용약관(v1.2)과 개인정보처리방침(v1.1)이 시행되고 있어요.",
  },
  boxLines: [
    "· 월정액 Basic과 선불 충전의 요금, 환불 기준을 정했어요.",
    "· 결제 정보와 보호자 정보를 처리하는 내용을 더했어요.",
  ],
  links: [
    { label: "바뀐 내용 비교 보기", href: TERMS_CHANGES_HREF },
    { label: "이용약관 전문", href: TERMS_FULL_TEXT_HREF },
    { label: "개인정보처리방침 전문", href: PRIVACY_FULL_TEXT_HREF },
  ],
  banner: {
    upcoming: "이용약관·개인정보처리방침 개정 안내 · 12월 30일 시행",
    effective: "이용약관·개인정보처리방침 개정 안내 · 12월 30일부터 시행 중",
  },
  settingsLabel: "약관·개인정보처리방침 개정 안내",
  settingsValue: "12월 30일 시행",
  detailsHref: TERMS_CHANGES_HREF,
};

/** 현재 고지 목록(앞에 있을수록 우선). 테스트 setup은 기존 화면 테스트가 날짜에 흔들리지 않게 이 목록을 비운다. */
export const LEGAL_NOTICES: readonly LegalNotice[] = [TERMS_V1_2_NOTICE];
