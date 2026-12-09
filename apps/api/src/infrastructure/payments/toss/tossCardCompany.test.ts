import { describe, expect, it } from "vitest";
import { cardCompanyFromIssuerCode, listTossCardCompanyCodes } from "./tossCardCompany";

// 토스 공식 카드사 코드표(https://docs.tosspayments.com/codes/org-codes, 2026-12-09 확인)를 그대로 옮긴 기대값.
const EXPECTED: Record<string, string> = {
  "3K": "기업비씨",
  "46": "광주",
  "71": "롯데",
  "30": "산업",
  "31": "BC",
  "51": "삼성",
  "38": "새마을",
  "41": "신한",
  "62": "신협",
  "36": "씨티",
  "33": "우리",
  W1: "우리",
  "37": "우체국",
  "39": "저축",
  "35": "전북",
  "42": "제주",
  "15": "카카오뱅크",
  "3A": "케이뱅크",
  "24": "토스뱅크",
  "21": "하나",
  "61": "현대",
  "11": "국민",
  "91": "농협",
  "34": "수협",
  "6D": "다이너스",
  "4M": "마스터",
  "3C": "유니온페이",
  "7A": "AMEX",
  "4J": "JCB",
  "4V": "비자",
};

describe("cardCompanyFromIssuerCode (토스 카드사 코드표)", () => {
  it.each(Object.entries(EXPECTED))("%s → %s", (code, name) => {
    expect(cardCompanyFromIssuerCode(code)).toBe(name);
  });

  it("표는 공식 코드 30개와 정확히 같다(빠지거나 더한 코드 없음)", () => {
    expect(Object.fromEntries(listTossCardCompanyCodes())).toEqual(EXPECTED);
    expect(listTossCardCompanyCodes()).toHaveLength(30);
  });

  it("모르는 코드는 null(지어내지 않는다)", () => {
    for (const code of ["00", "99", "W2", "3k", "w1", " 61", "61 ", "", "현대", "toString", "__proto__", "constructor"]) {
      expect(cardCompanyFromIssuerCode(code)).toBeNull();
    }
  });

  it("문자열이 아니면 null", () => {
    for (const value of [61, 11, null, undefined, true, {}, ["61"], { code: "61" }]) {
      expect(cardCompanyFromIssuerCode(value)).toBeNull();
    }
  });
});
