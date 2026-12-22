import { describe, expect, it } from "vitest";
import { basicPlanCopy, creditPlanCopy, creditsExhaustedRows } from "./creditPaywallCopy";

describe("creditPaywallCopy", () => {
  it("Basic 카드: 서버 plan.amount로 '월 27,000원'", () => {
    expect(basicPlanCopy({ id: "basic_monthly", name: "Basic", amount: 27000, interval: "month" })).toEqual({
      name: "Basic 월정액",
      price: "월 27,000원",
      description: "문제 무제한 · 자동결제, 언제든 해지",
    });
  });

  it("크레딧 카드: 가장 싼 충전권·문제당 크레딧·원 환산이 서버 값을 따른다", () => {
    expect(creditPlanCopy({ minPackAmount: 10000, creditsPerProblem: 10, wonPerCredit: 100 })).toEqual({
      name: "크레딧 충전",
      price: "10,000원부터",
      description: "문제 1개 = 10크레딧(1,000원) · 결제일부터 1년 이용",
    });
    expect(creditPlanCopy({ minPackAmount: 5000, creditsPerProblem: 12, wonPerCredit: 50 }).description).toBe(
      "문제 1개 = 12크레딧(600원) · 결제일부터 1년 이용",
    );
  });

  it("12D 행: 아는 값만", () => {
    expect(creditsExhaustedRows({ balance: 5, creditsPerProblem: 10 })).toEqual([
      { label: "남은 크레딧", value: "5크레딧" },
      { label: "문제 1개", value: "10크레딧" },
    ]);
    expect(creditsExhaustedRows({ balance: 1234, creditsPerProblem: null })).toEqual([{ label: "남은 크레딧", value: "1,234크레딧" }]);
    expect(creditsExhaustedRows({ balance: null, creditsPerProblem: null })).toEqual([]);
  });
});
