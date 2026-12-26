import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WorkLineList, type WorkLine } from "./WorkLineList";

const MOCK_LINES: WorkLine[] = [
  { lineNo: 1, latex: "x^2 - 4x + 3 = 0", isValid: true },
  { lineNo: 2, latex: "(x-1)(x-3) = 0", isValid: true },
  { lineNo: 3, latex: "x < 1 \\text{ 또는 } x < 3", isValid: false },
];

describe("WorkLineList", () => {
  it("빈 배열이면 아무것도 렌더링하지 않는다", () => {
    const { container } = render(<WorkLineList lines={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("각 줄을 줄 번호와 함께 렌더링한다", () => {
    render(<WorkLineList lines={MOCK_LINES} />);

    // 수식 안의 숫자와 섞이지 않게 각 줄의 줄 번호 칸만 본다.
    const lineNumbers = screen.getAllByRole("listitem").map((item) => item.firstElementChild?.textContent);
    expect(lineNumbers).toEqual(["1", "2", "3"]);
  });

  it("구분자 없는 LaTeX 줄을 기호가 아니라 수식으로 보여준다", () => {
    const { container } = render(
      <WorkLineList
        lines={[{ lineNo: 1, latex: "S(x)=xy=x\\left(100-\\frac{x}{50}\\right)", isValid: true }]}
      />,
    );

    const math = container.querySelector(".katex-html");
    expect(math?.querySelector(".mfrac")).not.toBeNull();
    expect(math?.textContent).not.toContain("\\");
  });

  it("정답으로 확인된 줄에는 '확인' 배지를 보여준다", () => {
    render(<WorkLineList lines={MOCK_LINES} />);

    expect(screen.getAllByText("확인")).toHaveLength(2);
  });

  it("막힌 지점으로 판정된 줄에는 '막힌 지점' 배지를 보여준다", () => {
    render(<WorkLineList lines={MOCK_LINES} />);

    expect(screen.getByText("막힌 지점")).toBeInTheDocument();
  });

  it("아직 판정 전(isValid=null)인 줄에는 판정 배지를 보여주지 않는다", () => {
    render(<WorkLineList lines={[{ lineNo: 1, latex: "x = 1", isValid: null }]} />);

    expect(screen.queryByText("확인")).not.toBeInTheDocument();
    expect(screen.queryByText("막힌 지점")).not.toBeInTheDocument();
  });

  it("onEdit이 없으면 '수정' 링크를 렌더링하지 않는다", () => {
    render(<WorkLineList lines={MOCK_LINES} />);

    expect(screen.queryByRole("button", { name: "수정" })).not.toBeInTheDocument();
  });

  it("onEdit이 있으면 헤더에 '수정' 링크를 보여주고, 누르면 호출된다", () => {
    const onEdit = vi.fn();
    render(<WorkLineList lines={MOCK_LINES} onEdit={onEdit} />);

    const editLink = screen.getByRole("button", { name: "수정" });
    fireEvent.click(editLink);

    expect(onEdit).toHaveBeenCalledTimes(1);
  });
});
