import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { ChoiceGroup } from "./ChoiceGroup";

function Harness({ variant }: { variant: "card" | "pill" | "chip" }) {
  const [value, setValue] = useState<"x" | "y" | null>(null);
  return (
    <>
      <h1 id="t">고르기</h1>
      <ChoiceGroup
        variant={variant}
        labelledBy="t"
        value={value}
        onChange={setValue}
        options={[
          { value: "x", title: "엑스" },
          { value: "y", title: "와이", description: "설명" },
        ]}
      />
    </>
  );
}

describe("ChoiceGroup", () => {
  it.each(["card", "pill", "chip"] as const)(
    "%s: 네이티브 라디오 그룹, 미리 선택 없음, 고르면 하나만 선택",
    (variant) => {
      render(<Harness variant={variant} />);
      const group = screen.getByRole("radiogroup", { name: "고르기" });
      expect(group).toBeInTheDocument();
      const x = screen.getByRole("radio", { name: "엑스" });
      expect(x).not.toBeChecked();
      fireEvent.click(x);
      expect(x).toBeChecked();
      expect(
        screen.getByRole("radio", { name: variant === "card" ? "와이 설명" : "와이" }),
      ).not.toBeChecked();
    },
  );

  it("chip(보호자 관계 BILL-5A): 흰 카드형 radius 8·그림자, 터치 높이 44px, pill 모양 아님", () => {
    render(<Harness variant="chip" />);
    const option = screen.getByRole("radio", { name: "엑스" }).nextElementSibling;
    expect(option).toHaveClass("bg-bg-elevated", "rounded-[8px]", "px-2.5", "min-h-11");
    expect(option?.className).toMatch(/drop-shadow/);
    expect(option).not.toHaveClass("rounded-full");
    // Figma 글자 16 Regular label/primary(흰 바탕 대비 14:1), "부"·"모" 최소 폭 46.
    expect(option).toHaveClass("text-[16px]", "font-normal", "text-label-primary", "min-w-[46px]");
    expect(option).not.toHaveClass("text-label-secondary");
  });
});
