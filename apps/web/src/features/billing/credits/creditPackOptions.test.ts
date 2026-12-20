import { describe, expect, it } from "vitest";
import { creditPackOptions } from "./creditPackOptions";

describe("creditPackOptions", () => {
  it("서버 값 그대로: 보너스 0은 설명 한 줄, 보너스 있으면 두 줄", () => {
    expect(
      creditPackOptions([
        { id: "a", name: "A", amount: 10000, credits: 100, bonusCredits: 0, totalCredits: 100, problems: 10 },
        { id: "b", name: "B", amount: 30000, credits: 300, bonusCredits: 20, totalCredits: 320, problems: 32 },
        { id: "c", name: "C", amount: 1000000, credits: 10000, bonusCredits: 1500, totalCredits: 11500, problems: 1150 },
      ]),
    ).toEqual([
      { value: "a", title: "10문제", description: "10,000원 · 100크레딧" },
      { value: "b", title: "32문제", description: ["30,000원 ·", "300크레딧 + 보너스 20크레딧"] },
      { value: "c", title: "1,150문제", description: ["1,000,000원 ·", "10,000크레딧 + 보너스 1,500크레딧"] },
    ]);
  });
});
