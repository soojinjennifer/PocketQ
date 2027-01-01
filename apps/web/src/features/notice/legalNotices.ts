/**
 * 유료서비스 출시·약관·개인정보처리방침 개정 고지 상수(NOTICE-1, `docs/PRD_WHYMATH.md` §4.14, `docs/legal/POLICY_2026-12.md` §7,
 * 공지문 `docs/legal/NOTICE_2026-12-22.md` §1).
 *
 * 서버 공지(NOTICE-2)가 생기기 전까지 고지 내용·기간은 이 상수가 유일한 기준이다. 고지 기록(BILL-12)은
 * `noticeStartsAt`·`effectiveAt`과 배포 커밋·시각을 `docs/DEPLOYMENT.md`·L1 결제 PRD §9에 남긴다.
 *
 * 일정: 12/22 18:00 게시 → 12/30 개정 약관 시행·크레딧 충전 시작 예정(기존 회원 자동 청구 없음) → 2027-01-22 00:00
 * 기존 회원의 중요한 일반 약관 변경 적용. `effectiveAt`(시행 전/후 문구 전환)은 개정 약관 시행 12/30이다. 고지를 읽는 것은 동의가 아니다 —
 * 읽음 처리를 "동의"로 부르지 않고, 확인 버튼은 "확인했어요"다. 일괄 재동의 게이트는 두지 않는다.
 *
 * 문구 출처: Figma NOTICE-1A 팝업 카드 `595:1268`(Solve `595:1253`·마이페이지 `595:1310`), NOTICE-1B 배너 `595:1500`,
 * 설정 메뉴 행 `595:1571`의 구조. 문구는 새 정책에 맞춰 바꿨다 — 결정 필요: Figma 문구 갱신.
 * 개정본(`2026-12-30`) 동의자에게는 고지 팝업을 띄우지 않는다(D16) — 판정은 page가 `useLegalNotice`의 `hasCurrentConsent`로 넘긴다.
 * 개정 요약과 문서 주소는 가입 동의 행과 함께 쓰므로 `shared/lib/legal/legalRevision.ts`에 있다.
 */

import {
  LEGAL_REVISION_SUMMARY_LINES,
  PRIVACY_CHANGES_HREF,
  PRIVACY_REVISED_HREF,
  TERMS_CHANGES_HREF,
  TERMS_REVISED_HREF,
} from "../../shared/lib/legal/legalRevision";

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
  /** 팝업 안내 상자의 번호 목록 항목(번호는 화면이 붙인다). */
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
 * 판매 안내 문장(2026-12-25): 크레딧 충전 12/30, 만 19세 미만 1/2(처리방침 위탁 추가 7일 고지), 무료 이용 1/1까지. Basic은 미정.
 * 시행 전후 같은 문장이고 실제로 열리기 전까지 "예정"으로 적는다. 날짜가 바뀌면 문장을 고치고 `version`을 올린다.
 */
const SALE_LINE = "크레딧 충전은 2026년 12월 30일에 시작했습니다. 2027년 1월 15일까지는 모든 회원이 지금처럼 무료로 이용할 수 있고, 2027년 1월 16일부터는 무료 체험이 끝난 회원이 AI 풀이를 이용하려면 크레딧이 필요합니다. 만 19세 미만 회원의 충전은 보호자 본인확인 준비가 늦어져, 시작일이 정해지면 따로 알려 드립니다. Basic 월정액은 시작일이 정해지면 따로 알려 드립니다. 일정이 바뀌면 다시 알려 드립니다.";

/** 기존 회원 안내 문장 — 12/30 전후 모두 같은 문장(날짜로 두 적용일을 밝힌다). */
const EXISTING_MEMBER_LINE =
  "기존 회원에게 자동으로 요금이 청구되지는 않습니다. 기존 회원에게는 이용약관의 중요한 변경 사항이 2027년 1월 22일부터 적용됩니다.";

export const TERMS_V1_2_NOTICE: LegalNotice = {
  id: "terms-v1.2",
  // 2: 진단 결과 저장(오답노트) 줄 추가와 무료 운영 종료일 수정(2026-12-23) — 이미 확인한 회원에게도 다시 보여 준다.
  // 3: 진단 결과 저장 시작일(12/30)을 알린다(2026-12-23 오너 결정, 7일 고지).
  // 4: 크레딧 충전 시작 예정일과 보호자 본인확인 위탁(2027-01-01)을 알린다(2026-12-25).
  // 5: 실제 게시가 12/26이 되어 만 19세 미만 충전 시작일을 1/2로, 무료 이용을 1/1까지로 바꾼다(2026-12-26 오너 결정).
  // 6: 무료 이용을 1/15까지 늘리고 만 19세 미만 충전 시작일을 미정으로 바꾼다(2027-01-02 오너 결정).
  version: 6,
  noticeStartsAt: "2026-12-22T18:00:00+09:00",
  effectiveAt: "2026-12-30T00:00:00+09:00",
  endsAt: "2027-01-29T23:59:59+09:00",
  title: "유료 서비스 출시와 약관 개정 안내",
  subtitle: {
    upcoming: `${SALE_LINE} ${EXISTING_MEMBER_LINE}`,
    effective: `${SALE_LINE} ${EXISTING_MEMBER_LINE}`,
  },
  boxLines: LEGAL_REVISION_SUMMARY_LINES,
  links: [
    { label: "이용약관 바뀐 내용 비교 보기", href: TERMS_CHANGES_HREF },
    { label: "개인정보처리방침 바뀐 내용 보기", href: PRIVACY_CHANGES_HREF },
    { label: "개정 이용약관 전문", href: TERMS_REVISED_HREF },
    { label: "개정 개인정보처리방침 전문", href: PRIVACY_REVISED_HREF },
  ],
  banner: {
    upcoming: "무료 이용 1월 15일까지 · 약관 개정은 기존 회원 1월 22일 적용",
    effective: "무료 이용 1월 15일까지 · 약관 개정은 기존 회원 1월 22일 적용",
  },
  settingsLabel: "약관·개인정보처리방침 개정 안내",
  settingsValue: "1월 22일 적용",
  detailsHref: TERMS_CHANGES_HREF,
};

/** 현재 고지 목록(앞에 있을수록 우선). 테스트 setup은 기존 화면 테스트가 날짜에 흔들리지 않게 이 목록을 비운다. */
export const LEGAL_NOTICES: readonly LegalNotice[] = [TERMS_V1_2_NOTICE];
