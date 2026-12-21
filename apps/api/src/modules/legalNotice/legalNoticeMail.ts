import { escapeHtml } from "../../infrastructure/notify/guardianMailTemplates";

/**
 * 12/22 개정 안내 개별 메일 문안(`docs/legal/NOTICE_2026-12-22.md` §2). 운영 고지 — 할인·쿠폰·구매 권유 문구를 넣지 않는다(§7, A11).
 * 수신자별 값이 없다(모든 회원에게 같은 본문). 링크만 웹 origin으로 만든다. 일반 텍스트와 단순 HTML 두 형식을 만든다 —
 * NCP SENS 메일 v2 본문은 HTML 하나라서 발송은 HTML로 하고, 텍스트는 미리보기·검토용이다.
 */

export const LEGAL_NOTICE_CONTACT_EMAIL = "soojin.jennifer@gmail.com";
export const LEGAL_NOTICE_MAIL_TITLE = "[수풀잉] 이용약관·개인정보처리방침 개정 및 적용 일정 안내";

export interface LegalNoticeMailLinks {
  termsChanges: string;
  privacyChanges: string;
  refund: string;
  overseasConsent: string;
}

export interface RenderedLegalNoticeMail {
  title: string;
  text: string;
  html: string;
}

/** 웹 origin(끝 슬래시 없음)으로 메일 링크를 만든다. */
export function legalNoticeLinks(webOrigin: string): LegalNoticeMailLinks {
  const origin = webOrigin.replace(/\/+$/, "");
  return {
    termsChanges: `${origin}/terms-v1.2-changes.html`,
    privacyChanges: `${origin}/privacy-v1.1-changes.html`,
    refund: `${origin}/terms-v1.2.html#refund`,
    overseasConsent: `${origin}/consent/overseas`,
  };
}

const INTRO = [
  "수풀잉의 유료서비스 제공에 따라 이용약관과 개인정보처리방침이 변경됩니다.",
  "기존 회원에게 자동으로 요금이 청구되지는 않습니다. 유료 상품은 직접 구매하고 결제에 동의한 경우에만 이용이 시작됩니다.",
];

const SCHEDULE = [
  "신규 유료 상품(Basic 월정액·크레딧 충전) 판매 시작: 준비를 마치면 따로 안내합니다. 판매를 시작하기 전까지는 지금처럼 무료로 이용할 수 있습니다",
  "기존 회원 일반 이용약관의 중요한 변경 적용 예정일: 2027년 1월 22일",
  "주요 변경: 구독·충전 상품, 환불·해지, 미성년자 결제, 개인정보 처리 및 국외 이전 안내",
];

const CONSENT_NOTE = "로그인한 뒤 동의 화면에서 직접 선택해야 동의로 기록됩니다. 이 메일을 열거나 링크를 누르는 것만으로는 동의가 아닙니다.";
const FOOTER = "이 이메일은 서비스 계약과 개인정보 처리 변경을 안내하기 위한 운영 고지입니다.";

export function renderLegalNoticeMail(links: LegalNoticeMailLinks): RenderedLegalNoticeMail {
  const text = [
    ...INTRO,
    "",
    ...SCHEDULE.map((line) => `- ${line}`),
    `- 상세 변경 내용·각 처리의 적용일: 이용약관 ${links.termsChanges} · 개인정보처리방침 ${links.privacyChanges}`,
    `- 변경을 원하지 않는 경우의 이용 종료·정산·환불 안내: ${links.refund}`,
    `- 해외 서버 이용(개인정보 국외 이전) 동의하기: ${links.overseasConsent}`,
    `  ${CONSENT_NOTE}`,
    `- 문의: ${LEGAL_NOTICE_CONTACT_EMAIL}`,
    "",
    FOOTER,
  ].join("\n");

  const a = (href: string, label: string) => `<a href="${escapeHtml(href)}">${escapeHtml(label)}</a>`;
  const li = (content: string) => `<li style="margin:0 0 6px;">${content}</li>`;
  const html = [
    `<div style="margin:0;padding:24px 16px;font-family:-apple-system,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;font-size:15px;line-height:1.6;">`,
    `<div style="max-width:560px;margin:0 auto;">`,
    ...INTRO.map((line) => `<p style="margin:0 0 12px;">${escapeHtml(line)}</p>`),
    `<ul style="margin:0 0 12px;padding-left:20px;">`,
    ...SCHEDULE.map((line) => li(escapeHtml(line))),
    li(`상세 변경 내용·각 처리의 적용일: ${a(links.termsChanges, "이용약관 바뀐 내용")} · ${a(links.privacyChanges, "개인정보처리방침 바뀐 내용")}`),
    li(`변경을 원하지 않는 경우의 이용 종료·정산·환불 안내: ${a(links.refund, links.refund)}`),
    li(`해외 서버 이용(개인정보 국외 이전) 동의하기: ${a(links.overseasConsent, links.overseasConsent)}<br>${escapeHtml(CONSENT_NOTE)}`),
    li(`문의: ${a(`mailto:${LEGAL_NOTICE_CONTACT_EMAIL}`, LEGAL_NOTICE_CONTACT_EMAIL)}`),
    `</ul>`,
    `<p style="margin:24px 0 0;font-size:12px;">${escapeHtml(FOOTER)}</p>`,
    `</div></div>`,
  ].join("");

  return { title: LEGAL_NOTICE_MAIL_TITLE, text, html };
}
