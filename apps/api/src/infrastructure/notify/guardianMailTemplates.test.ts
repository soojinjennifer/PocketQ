import { describe, expect, it } from "vitest";
import { consentRequestMail, decisionReceiptMail, escapeHtml, formatKstDateTime, GUARDIAN_MAIL_TITLES } from "./guardianMailTemplates";

const LINK = "https://pocketq.test/guardian-consent/Abc_DEF-123abcdefghijklmnopqrstuvwxyz0123456";
const REVOKE = "https://pocketq.test/guardian-consent/revoke/Rev_KEY-123abcdefghijklmnopqrstuvwxyz012345";

function assertCommon(body: string): void {
  // 무채색·외부 리소스 없음(D6), 금액·환불 문구 없음(D4), 정보성·발신 전용 꼬리말과 운영자 표기
  expect(body).not.toMatch(/<img|<script|<link|@import|url\(/i);
  expect((body.match(/https?:\/\/[^\s"<]+/g) ?? []).every((url) => url.startsWith("https://pocketq.test/"))).toBe(true);
  expect(body).not.toMatch(/원|₩|환불|해지|금액/);
  expect(body).toContain("정보성 메일");
  expect(body).toContain("발신 전용");
  expect(body).toContain("운영자: 더그라운드모여");
  for (const color of body.match(/#[0-9a-f]{6}/gi) ?? []) {
    const hex = color.slice(1).toLowerCase();
    expect(hex.slice(0, 2) === hex.slice(2, 4) && hex.slice(2, 4) === hex.slice(4, 6), color).toBe(true);
  }
}

describe("보호자 안내 메일 문안", () => {
  it("동의 요청: 고정 제목(닉네임 없음), 닉네임 이스케이프, 링크 원문, 만료 KST", () => {
    const mail = consentRequestMail({ scope: "subscription", studentNickname: `<b>"민수"&'</b>`, link: LINK, expiresAt: new Date("2027-01-17T05:00:00Z") });
    expect(mail.title).toBe("[수풀잉] 자녀의 구독 결제 동의 요청");
    expect(mail.title).not.toContain("민수");
    expect(mail.body).toContain("&lt;b&gt;&quot;민수&quot;&amp;&#39;&lt;/b&gt;");
    expect(mail.body).not.toContain("<b>");
    expect(mail.body).toContain(`href="${LINK}"`);
    expect(mail.body).toContain(`<br>${LINK}</p>`);
    expect(mail.body).toContain("2027년 1월 17일 오후 2시(한국 시간)");
    assertCommon(mail.body);
  });

  it("닉네임이 없으면 '자녀가'", () => {
    expect(consentRequestMail({ scope: "subscription", studentNickname: null, link: LINK, expiresAt: new Date("2027-01-17T05:00:00Z") }).body).toContain("자녀가 수풀잉");
  });

  it("동의 완료: 철회 링크 원문 포함 / 거절: 링크 없음", () => {
    const approved = decisionReceiptMail({ scope: "subscription", decision: "approved", revokeLink: REVOKE });
    expect(approved.title).toBe(GUARDIAN_MAIL_TITLES.approved);
    expect(approved.body).toContain(`href="${REVOKE}"`);
    expect(approved.body).toContain(`<br>${REVOKE}</p>`);
    assertCommon(approved.body);

    const declined = decisionReceiptMail({ scope: "subscription", decision: "declined" });
    expect(declined.title).toBe(GUARDIAN_MAIL_TITLES.declined);
    expect(declined.body).not.toContain("guardian-consent");
    assertCommon(declined.body);
  });

  it("이스케이프·KST 표기 단위", () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
    expect(formatKstDateTime(new Date("2026-12-31T15:05:00Z"))).toBe("2027년 1월 1일 오전 12시 5분(한국 시간)");
    expect(formatKstDateTime(new Date("2027-01-17T03:30:00Z"))).toBe("2027년 1월 17일 오후 12시 30분(한국 시간)");
  });
});
