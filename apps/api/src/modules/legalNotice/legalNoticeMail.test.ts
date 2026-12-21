import { describe, expect, it } from "vitest";
import { legalNoticeLinks, renderLegalNoticeMail } from "./legalNoticeMail";

describe("12/22 개정 안내 메일 문안", () => {
  const mail = renderLegalNoticeMail(legalNoticeLinks("https://pocketq.example"));

  it("판매 시작일을 확정해 적지 않는다(2026-12-21 오너 결정 B: 무료 운영 종료일 없음)", () => {
    for (const body of [mail.text, mail.html]) {
      expect(body).not.toContain("판매 시작: 2026년 12월 30일");
      expect(body).toContain("판매를 시작하기 전까지는 지금처럼 무료로 이용할 수 있습니다");
      expect(body).toContain("2027년 1월 22일");
    }
  });
});
