import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ResultPanelBody } from "./ResultPanelBody";

function bodyOf(container: HTMLElement): HTMLElement {
  const body = container.firstElementChild;
  if (!(body instanceof HTMLElement)) throw new Error("본문 없음");
  return body;
}

describe("ResultPanelBody(결과 본문 스크롤 영역)", () => {
  it("세로만 스크롤하고 가로 넘침은 막는다(overflow-x-hidden·wrap-break-word·touch-pan-y)", () => {
    const { container } = render(
      <ResultPanelBody>
        <p>내용</p>
      </ResultPanelBody>,
    );
    const body = bodyOf(container);

    expect(screen.getByText("내용")).toBeInTheDocument();
    for (const token of ["flex", "flex-1", "flex-col", "gap-3", "overflow-y-auto", "overflow-x-hidden", "wrap-break-word", "touch-pan-y"]) {
      expect(body.classList.contains(token)).toBe(true);
    }
    expect(body.getAttribute("aria-live")).toBe("polite");
  });

  it("padding 기본값은 default(px-5 pb-5)다", () => {
    const body = bodyOf(render(<ResultPanelBody>x</ResultPanelBody>).container);

    expect(body.classList.contains("px-5")).toBe(true);
    expect(body.classList.contains("pb-5")).toBe(true);
    expect(body.classList.contains("p-5")).toBe(false);
  });

  it("padding=loading이면 p-5만 쓴다", () => {
    const body = bodyOf(render(<ResultPanelBody padding="loading">x</ResultPanelBody>).container);

    expect(body.classList.contains("p-5")).toBe(true);
    expect(body.classList.contains("px-5")).toBe(false);
    expect(body.classList.contains("pb-5")).toBe(false);
  });
});
