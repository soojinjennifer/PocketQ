import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderAnswerText, renderMathText } from "./renderMathText";

describe("renderMathText", () => {
  it("수식 구분자가 없으면 원본 텍스트를 그대로 렌더링한다", () => {
    const { container } = render(<div>{renderMathText("일반 텍스트입니다.")}</div>);

    expect(container.textContent).toBe("일반 텍스트입니다.");
    expect(container.querySelector(".katex")).toBeNull();
  });

  it("인라인 수식(\\( \\))을 KaTeX HTML로 변환한다", () => {
    const { container } = render(<div>{renderMathText("정답은 \\(x=2\\)입니다.")}</div>);

    expect(container.querySelector(".katex")).not.toBeNull();
    expect(container.textContent).toContain("정답은");
    expect(container.textContent).toContain("입니다.");
  });

  it("블록 수식(\\[ \\])을 displayMode로 렌더링한다", () => {
    const { container } = render(<div>{renderMathText("\\[\\boxed{x=2}\\]")}</div>);

    expect(container.querySelector(".katex-display")).not.toBeNull();
  });

  it("$...$/$$...$$ 구분자도 방어적으로 지원한다", () => {
    const { container } = render(<div>{renderMathText("$x=2$ 그리고 $$y=3$$")}</div>);

    const katexNodes = container.querySelectorAll(".katex");
    expect(katexNodes.length).toBe(2);
  });

  it("잘못된 수식은 예외를 던지지 않고 원본 구분자를 포함한 텍스트로 폴백한다", () => {
    const { container } = render(<div>{renderMathText("\\(\\frac{1\\)")}</div>);

    expect(container.querySelector(".katex")).toBeNull();
    expect(container.textContent).toContain("\\(\\frac{1\\)");
  });

  describe("블록 수식 래퍼(2026-11-19, 긴 수식 가로 넘침 수정)", () => {
    const WRAPPER_TOKENS = ["block", "max-w-full", "overflow-x-auto", "overflow-y-hidden", "overscroll-x-contain"];

    it("블록 수식의 .katex-display 부모 span에만 수식 단위 가로 스크롤 클래스를 붙인다(새 노드 없음)", () => {
      const { container } = render(<div>{renderMathText("앞 \\[x^2+1\\] 뒤")}</div>);

      const display = container.querySelector(".katex-display");
      const wrapper = display?.parentElement;
      expect(wrapper?.tagName).toBe("SPAN");
      expect(wrapper?.parentElement).toBe(container.firstElementChild);
      expect([...(wrapper?.classList ?? [])].sort()).toEqual([...WRAPPER_TOKENS].sort());
    });

    it("$$...$$ 블록 수식도 같은 래퍼 클래스를 갖는다", () => {
      const { container } = render(<div>{renderMathText("$$y=3$$")}</div>);

      expect(container.querySelector(".katex-display")?.parentElement?.className).toContain("overflow-x-auto");
    });

    it("인라인 수식·텍스트 span에는 클래스가 없다", () => {
      const { container } = render(<div>{renderMathText("정답은 \\(x=2\\)입니다. $y$")}</div>);

      const spans = [...(container.firstElementChild?.children ?? [])];
      expect(spans.length).toBe(4);
      for (const span of spans) {
        expect(span.getAttribute("class")).toBeNull();
      }
    });

    it("블록 수식 렌더 실패 폴백 span에는 클래스가 없다", () => {
      const { container } = render(<div>{renderMathText("\\[\\frac{1\\]")}</div>);

      const [fallback] = [...(container.firstElementChild?.children ?? [])];
      expect(fallback?.textContent).toBe("\\[\\frac{1\\]");
      expect(fallback?.getAttribute("class")).toBeNull();
      expect(container.querySelector(".overflow-x-auto")).toBeNull();
    });
  });
});

describe("renderAnswerText", () => {
  function renderAnswer(text: string) {
    const { container } = render(<div>{renderAnswerText(text)}</div>);
    const root = container.firstElementChild as HTMLElement;
    const math = [...root.querySelectorAll(".katex-html")].map((node) => node.textContent);
    // KaTeX는 같은 수식을 MathML로도 넣으므로, 수식을 뺀 나머지 문장만 따로 본다.
    const clone = root.cloneNode(true) as HTMLElement;
    clone.querySelectorAll(".katex").forEach((node) => node.replaceWith("□"));
    return { math, prose: clone.textContent, root };
  }

  it.each([
    ["x\\in(-\\infty,\\infty)", "□"],
    ["x=1 \\text{ 또는 } x=3", "□"],
    ["\\begin{cases}x=1\\\\\ny=2\\end{cases}", "□"],
    ["x^2+1", "□"],
    ["x=\\frac{1}{2} 또는 x=\\sqrt{3}", "□ 또는 □"],
    ["최솟값은 \\frac{1}{2}입니다.", "최솟값은 □입니다."],
    ["① \\sqrt{2}\n② \\sqrt{3}", "① □\n② □"],
    ["\\(x=1\\) 또는 \\frac{1}{2}", "□ 또는 □"],
  ])("구분자 없는 LaTeX %s 를 수식으로 바꾼다", (input, prose) => {
    expect(renderAnswer(input).prose).toBe(prose);
  });

  it.each(["x = 2 또는 x = 3", "최솟값은 -1입니다.", "(2, 2)", "50%"])(
    "LaTeX가 아닌 답 %s 은 renderMathText와 DOM이 같다",
    (input) => {
      const { container } = render(<div>{renderMathText(input)}</div>);
      expect(renderAnswer(input).root.innerHTML).toBe(container.firstElementChild?.innerHTML);
    },
  );

  it("%를 주석으로 삼키지 않는다", () => {
    expect(renderAnswer("\\frac{1}{2}=50%, x=3").math[0]).toContain("%,x=3");
  });

  it("잘리거나 잘못된 LaTeX는 구분자를 덧붙이지 않고 원문 그대로 보여준다", () => {
    expect(renderAnswer("x=\\frac{1}{").prose).toBe("x=\\frac{1}{");
  });
});
