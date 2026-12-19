import { fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { ChoiceSection } from "./ChoiceSection";

describe("ChoiceSection", () => {
  it("기본(구독 해지 선택지): 제목 h3 + Footnote 줄 + pill-glass 버튼, 제목은 초점 대상이 아니다", () => {
    const onSelect = vi.fn();
    const { container } = render(
      <ChoiceSection
        title="자동갱신 해지"
        lines={["첫 줄", "둘째 줄"]}
        actionLabel="자동갱신 해지하기"
        onSelect={onSelect}
        busy={false}
      />,
    );
    const heading = screen.getByRole("heading", { level: 3, name: "자동갱신 해지" });
    expect(heading).not.toHaveAttribute("tabindex");
    expect(container.querySelector("section")).toHaveClass(
      "border-separator",
      "border-b",
      "last:border-b-0",
    );
    fireEvent.click(screen.getByRole("button", { name: "자동갱신 해지하기" }));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("busy면 버튼 disabled + aria-busy, disabled만이면 aria-busy 없음", () => {
    const { rerender } = render(
      <ChoiceSection title="t" lines={[]} actionLabel="a" onSelect={() => undefined} busy />,
    );
    expect(screen.getByRole("button", { name: "a" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "a" })).toHaveAttribute("aria-busy", "true");
    rerender(
      <ChoiceSection title="t" lines={[]} actionLabel="a" onSelect={() => undefined} disabled />,
    );
    expect(screen.getByRole("button", { name: "a" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "a" })).not.toHaveAttribute("aria-busy");
  });

  it("status·action·headingRef 슬롯", () => {
    const ref = createRef<HTMLHeadingElement>();
    render(
      <ChoiceSection
        title="AI"
        lines={["효과"]}
        status={<span>동의함</span>}
        action={<a href="/x">동의하러 가기</a>}
        headingRef={ref}
      />,
    );
    expect(screen.getByText("동의함")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "동의하러 가기" })).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    expect(ref.current).toHaveAttribute("tabindex", "-1");
  });
});
