import { describe, expect, it } from "vitest";
import { TERMS_V1_2_NOTICE, type LegalNotice } from "./legalNotices";
import { selectActiveNotice, selectPublishedNotice } from "./selectActiveNotice";

const NOTICES = [TERMS_V1_2_NOTICE];
const at = (iso: string) => Date.parse(iso);

describe("selectActiveNotice — KST 경계(NOTICE-1 수용 기준)", () => {
  it("노출 시작 12/22 18:00 KST 1초 전에는 고지가 없다", () => {
    expect(selectActiveNotice(NOTICES, at("2026-12-22T17:59:59+09:00"))).toBeNull();
    expect(selectActiveNotice(NOTICES, at("2026-12-22T17:59:59.999+09:00"))).toBeNull();
  });

  it("노출 시작 시각 정각(= UTC 09:00)부터 '시행 예정' 고지가 있다", () => {
    expect(selectActiveNotice(NOTICES, at("2026-12-22T18:00:00+09:00"))).toEqual({
      notice: TERMS_V1_2_NOTICE,
      phase: "upcoming",
    });
    // 기기 시간대와 무관 — 같은 순간을 UTC로 표기해도 같다.
    expect(selectActiveNotice(NOTICES, at("2026-12-22T09:00:00Z"))?.phase).toBe("upcoming");
  });

  it("시행일 12/30 00:00 KST 1초 전은 '시행 예정', 정각부터 '시행'", () => {
    expect(selectActiveNotice(NOTICES, at("2026-12-29T23:59:59+09:00"))?.phase).toBe("upcoming");
    expect(selectActiveNotice(NOTICES, at("2026-12-30T00:00:00+09:00"))?.phase).toBe("effective");
  });

  it("배너 끝 2027-01-29 23:59:59 KST까지(그 초 포함) 있고 1/30 00:00부터 없다", () => {
    expect(selectActiveNotice(NOTICES, at("2027-01-29T23:59:59.999+09:00"))?.phase).toBe("effective");
    expect(selectActiveNotice(NOTICES, at("2027-01-30T00:00:00+09:00"))).toBeNull();
  });

  it("해석할 수 없는 시각의 고지는 건너뛴다", () => {
    const broken: LegalNotice = { ...TERMS_V1_2_NOTICE, id: "broken", noticeStartsAt: "not-a-date" };
    expect(selectActiveNotice([broken], at("2026-12-25T00:00:00+09:00"))).toBeNull();
    expect(selectActiveNotice([broken, TERMS_V1_2_NOTICE], at("2026-12-25T00:00:00+09:00"))?.notice).toBe(
      TERMS_V1_2_NOTICE,
    );
  });
});

describe("selectPublishedNotice — 설정 메뉴 행", () => {
  it("노출 시작 전에는 없고, 시작 뒤에는 배너 기간이 끝나도 있다", () => {
    expect(selectPublishedNotice(NOTICES, at("2026-12-22T17:59:59+09:00"))).toBeNull();
    expect(selectPublishedNotice(NOTICES, at("2026-12-22T18:00:00+09:00"))).toBe(TERMS_V1_2_NOTICE);
    expect(selectPublishedNotice(NOTICES, at("2027-03-01T00:00:00+09:00"))).toBe(TERMS_V1_2_NOTICE);
  });
});

describe("TERMS_V1_2_NOTICE 상수", () => {
  it("승인된 기간·링크를 그대로 갖는다", () => {
    expect(TERMS_V1_2_NOTICE).toMatchObject({
      id: "terms-v1.2",
      noticeStartsAt: "2026-12-22T18:00:00+09:00",
      effectiveAt: "2026-12-30T00:00:00+09:00",
      endsAt: "2027-01-29T23:59:59+09:00",
      detailsHref: "/terms-v1.2-changes.html",
      settingsLabel: "약관·개인정보처리방침 개정 안내",
      settingsValue: "1월 22일 적용",
    });
    expect(TERMS_V1_2_NOTICE.banner).toEqual({
      upcoming: "유료 서비스 출시·약관 개정 안내 · 12월 30일 Basic 판매 시작, 기존 회원 1월 22일 적용",
      effective: "유료 서비스 출시·약관 개정 안내 · 12월 30일부터 Basic 판매 중, 기존 회원 1월 22일 적용",
    });
    expect(TERMS_V1_2_NOTICE.links.map((link) => link.href)).toEqual([
      "/terms-v1.2-changes.html",
      "/privacy-v1.1-changes.html",
      "/terms-v1.2.html",
      "/privacy-v1.1.html",
    ]);
  });
});
