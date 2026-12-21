import { describe, expect, it } from "vitest";
import {
  creditBalanceLabel,
  creditBalanceRows,
  creditCheckoutRows,
  creditConsentHint,
  creditRateHint,
  grantedCreditsLabel,
} from "./creditCheckoutRows";

const PACK = { id: "b", name: "B", amount: 30000, credits: 300, bonusCredits: 20, totalCredits: 320, problems: 32 };

describe("creditCheckoutRows", () => {
  it("잔액은 서버 문제 수·크레딧 그대로(D-W2)", () => {
    expect(creditBalanceLabel({ balance: 1234, problems: 123 })).toBe("123문제 · 1,234크레딧");
    expect(creditBalanceRows({ balance: 30, paidBalance: 30, bonusBalance: 0, problems: 3 })).toEqual([
      { label: "현재 잔액", value: "3문제 · 30크레딧" },
    ]);
  });

  it("결제 확인 3행: 선택 전 '-', 선택 뒤 서버 금액·크레딧", () => {
    expect(creditCheckoutRows(null)).toEqual([
      { label: "오늘 결제금액", value: "-" },
      { label: "지급 크레딧", value: "-" },
      { label: "유효기간", value: "충전일부터 1년" },
    ]);
    expect(creditCheckoutRows(PACK)).toEqual([
      { label: "오늘 결제금액", value: "30,000원" },
      { label: "지급 크레딧", value: "300크레딧 + 보너스 20크레딧" },
      { label: "유효기간", value: "충전일부터 1년" },
    ]);
    expect(grantedCreditsLabel(100, 0)).toBe("100크레딧");
  });

  it("힌트·버튼 사유 문구", () => {
    expect(creditRateHint({ creditsPerProblem: 10, wonPerCredit: 100 })).toBe("1문제 = 10크레딧 = 1,000원 · 사진 인식은 무료예요.");
    expect(creditConsentHint(false)).toBe("충전권을 고르고 두 항목에 모두 동의하면 결제할 수 있어요");
    expect(creditConsentHint(true)).toBe("두 항목에 모두 동의하면 결제할 수 있어요");
  });
});
