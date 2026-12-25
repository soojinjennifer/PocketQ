import type { GuardianConsentScope } from "shared-types";

/**
 * 보호자 동의 안내 메일 문안(L1_BILLING §4.5, 오너 결정 D2·D4·D6·D7 — 2026-11-29).
 * - 3종: 동의 요청 · 동의 완료(철회 링크) · 거절 안내. 철회 완료 메일은 없다.
 * - 금액·해지·환불 문구는 넣지 않는다(보호자 화면에서 안내, D4). 제목에 학생 닉네임을 넣지 않는다.
 * - 무채색 기본, 외부 이미지·글꼴·스크립트 없음(D6). 학생 닉네임 등 사용자 값은 HTML 이스케이프한다.
 * - 링크는 버튼과 함께 원문 주소도 보여 준다(버튼이 막힌 메일 앱 대비). 정보성·발신 전용 꼬리말.
 * - 충전 동의(scope "credit_packs", 2026-12-25 오너 승인 시안 L4-5)는 같은 틀에 문구만 다르다. 충전 1건에만 쓰는 동의라는 점을 알린다.
 * 문구는 오너 검토 대상이다.
 */

export const GUARDIAN_MAIL_SERVICE_NAME = "수풀잉";
/** `apps/web/public/privacy.html`의 운영자 표기. */
export const GUARDIAN_MAIL_OPERATOR_NAME = "더그라운드모여";

export const GUARDIAN_MAIL_TITLES = {
  consentRequest: "[수풀잉] 자녀의 구독 결제 동의 요청",
  creditConsentRequest: "[수풀잉] 자녀의 크레딧 충전 동의 요청",
  approved: "[수풀잉] 보호자 동의 완료 안내",
  declined: "[수풀잉] 보호자 동의 거절 안내",
} as const;

export interface GuardianMail {
  title: string;
  body: string;
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** "2027년 1월 17일 오후 2시 5분(한국 시간)". */
export function formatKstDateTime(date: Date): string {
  const kst = new Date(date.getTime() + 9 * 60 * 60 * 1000);
  const hour = kst.getUTCHours();
  const meridiem = hour < 12 ? "오전" : "오후";
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  const minute = kst.getUTCMinutes();
  return `${kst.getUTCFullYear()}년 ${kst.getUTCMonth() + 1}월 ${kst.getUTCDate()}일 ${meridiem} ${hour12}시${minute === 0 ? "" : ` ${minute}분`}(한국 시간)`;
}

function privacyUrl(link: string): string | null {
  try {
    return `${new URL(link).origin}/privacy.html`;
  } catch {
    return null;
  }
}

const STYLE = {
  wrap: "margin:0;padding:24px 16px;background:#ffffff;color:#111111;font-family:-apple-system,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;font-size:15px;line-height:1.6;",
  box: "max-width:560px;margin:0 auto;",
  heading: "margin:0 0 16px;font-size:18px;font-weight:700;color:#111111;",
  p: "margin:0 0 12px;color:#111111;",
  button: "display:inline-block;padding:12px 20px;background:#111111;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:700;",
  raw: "margin:12px 0;word-break:break-all;font-size:13px;color:#444444;",
  footer: "margin:24px 0 0;padding-top:16px;border-top:1px solid #dddddd;font-size:12px;color:#666666;",
} as const;

function linkBlock(link: string, label: string): string {
  const href = escapeHtml(link);
  return [
    `<p style="${STYLE.p}"><a href="${href}" style="${STYLE.button}">${escapeHtml(label)}</a></p>`,
    `<p style="${STYLE.raw}">버튼이 열리지 않으면 아래 주소를 복사해 브라우저에 붙여 넣어 주세요.<br>${href}</p>`,
  ].join("\n");
}

function footer(link: string | null): string {
  const privacy = link ? privacyUrl(link) : null;
  return [
    `<div style="${STYLE.footer}">`,
    `<p style="margin:0 0 6px;">이 메일은 ${GUARDIAN_MAIL_SERVICE_NAME}의 보호자 동의 절차를 알려 드리는 정보성 메일이며 발신 전용이에요. 회신하셔도 답을 받을 수 없어요.</p>`,
    privacy
      ? `<p style="margin:0 0 6px;">문의는 <a href="${escapeHtml(privacy)}" style="color:#666666;">개인정보처리방침</a>에 적힌 연락처로 해 주세요.</p>`
      : "",
    `<p style="margin:0;">운영자: ${GUARDIAN_MAIL_OPERATOR_NAME} · 서비스: ${GUARDIAN_MAIL_SERVICE_NAME}</p>`,
    "</div>",
  ]
    .filter((line) => line !== "")
    .join("\n");
}

function layout(heading: string, inner: string, link: string | null): string {
  return [
    '<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>',
    `<body style="${STYLE.wrap}"><div style="${STYLE.box}">`,
    `<h1 style="${STYLE.heading}">${escapeHtml(heading)}</h1>`,
    inner,
    footer(link),
    "</div></body></html>",
  ].join("\n");
}

export function consentRequestMail({
  scope,
  studentNickname,
  link,
  expiresAt,
}: {
  scope: GuardianConsentScope;
  studentNickname: string | null;
  link: string;
  expiresAt: Date;
}): GuardianMail {
  const credit = scope === "credit_packs";
  const who = studentNickname ? `"${escapeHtml(studentNickname)}" 학생이` : "자녀가";
  const inner = [
    `<p style="${STYLE.p}">안녕하세요, ${GUARDIAN_MAIL_SERVICE_NAME}입니다.</p>`,
    `<p style="${STYLE.p}">${who} ${GUARDIAN_MAIL_SERVICE_NAME} ${credit ? "크레딧 충전을" : "구독 결제를"} 위해 보호자(법정대리인)의 동의를 요청했어요. 아래 버튼을 눌러 ${credit ? "충전" : "결제"} 조건을 확인한 뒤 동의 여부를 선택해 주세요.</p>`,
    ...(credit ? [`<p style="${STYLE.p}">이번 충전 1건에만 쓰는 동의예요. 다음 충전은 다시 동의를 요청해요.</p>`] : []),
    linkBlock(link, `${credit ? "충전" : "결제"} 조건 확인하고 동의하기`),
    `<p style="${STYLE.p}">이 링크는 <strong>${escapeHtml(formatKstDateTime(expiresAt))}</strong>까지 쓸 수 있어요. 링크를 다른 사람에게 전달하지 마세요.</p>`,
    `<p style="${STYLE.p}">요청한 적이 없거나 동의하지 않으시면 이 메일을 무시하셔도 돼요.</p>`,
  ].join("\n");
  return { title: credit ? GUARDIAN_MAIL_TITLES.creditConsentRequest : GUARDIAN_MAIL_TITLES.consentRequest, body: layout("보호자 동의 요청", inner, link) };
}

export function decisionReceiptMail({
  scope,
  decision,
  revokeLink,
}: {
  scope: GuardianConsentScope;
  decision: "approved" | "declined";
  revokeLink?: string;
}): GuardianMail {
  const credit = scope === "credit_packs";
  if (decision === "approved") {
    const inner = [
      `<p style="${STYLE.p}">안녕하세요, ${GUARDIAN_MAIL_SERVICE_NAME}입니다.</p>`,
      `<p style="${STYLE.p}">자녀의 ${GUARDIAN_MAIL_SERVICE_NAME} ${credit ? "크레딧 충전 1건" : "구독 결제"}에 대한 보호자 동의가 완료됐어요.</p>`,
      ...(revokeLink
        ? [
            `<p style="${STYLE.p}">${credit ? "결제하기 전까지 동의를 철회할 수 있어요. 철회하려면" : "나중에 동의를 철회하려면"} 아래 버튼을 눌러 주세요. 철회 링크는 이 메일로만 안내하니 메일을 보관해 주세요.</p>`,
            linkBlock(revokeLink, "동의 철회하기"),
          ]
        : []),
    ].join("\n");
    return { title: GUARDIAN_MAIL_TITLES.approved, body: layout("보호자 동의 완료", inner, revokeLink ?? null) };
  }
  const inner = [
    `<p style="${STYLE.p}">안녕하세요, ${GUARDIAN_MAIL_SERVICE_NAME}입니다.</p>`,
    `<p style="${STYLE.p}">자녀의 ${GUARDIAN_MAIL_SERVICE_NAME} ${credit ? "크레딧 충전 동의 요청을 거절하셨어요. 자녀는 이번 충전을 결제할 수 없어요." : "구독 결제 동의 요청을 거절하셨어요. 자녀는 구독을 결제할 수 없어요."}</p>`,
    `<p style="${STYLE.p}">마음이 바뀌면 자녀가 앱에서 동의 요청을 다시 보내면 돼요.</p>`,
  ].join("\n");
  return { title: GUARDIAN_MAIL_TITLES.declined, body: layout("보호자 동의 거절", inner, null) };
}
