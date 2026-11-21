import { describe, expect, it } from "vitest";
import { applyMathOverflowDelta, hasMathOverflowTarget } from "./mathOverflowDelta";

describe("mathOverflowDelta", () => {
  it("블록 수식 래퍼와 본문 스크롤 영역에만 승인 토큰을 더한다", () => {
    const html =
      '<div class="flex overflow-y-auto" aria-live="polite"><p><span>글</span><span><span class="katex-display">x</span></span><span><span class="katex">y</span></span></p></div>';
    const result = applyMathOverflowDelta(html);

    expect(result).toBe(
      '<div class="flex overflow-y-auto overflow-x-hidden wrap-break-word" aria-live="polite"><p><span>글</span><span class="block max-w-full overflow-x-auto overflow-y-hidden overscroll-x-contain"><span class="katex-display">x</span></span><span><span class="katex">y</span></span></p></div>',
    );
  });

  it("aria-live=polite가 아니거나 overflow-y-auto가 없는 div는 건드리지 않는다", () => {
    const html = '<div class="overflow-y-auto" aria-live="off"></div><div aria-live="polite"></div><span><span class="katex-display"></span></span>';

    expect(applyMathOverflowDelta(html)).toBe(
      '<div class="overflow-y-auto" aria-live="off"></div><div aria-live="polite"></div><span class="block max-w-full overflow-x-auto overflow-y-hidden overscroll-x-contain"><span class="katex-display"></span></span>',
    );
  });

  it("대상이 0개면 예외를 던진다", () => {
    expect(() => applyMathOverflowDelta('<div aria-live="polite"><p>x</p></div>')).toThrow(/0개/);
  });

  it("표지 판별", () => {
    expect(hasMathOverflowTarget('<div aria-live="polite"></div>')).toBe(true);
    expect(hasMathOverflowTarget('<span class="katex-display"></span>')).toBe(true);
    expect(hasMathOverflowTarget("<p>x</p>")).toBe(false);
  });
});
