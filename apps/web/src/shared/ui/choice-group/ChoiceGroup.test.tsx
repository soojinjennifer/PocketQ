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

  it("card(Figma Grade Card `35:35`, Age Cards `601:1556`): 제목 20/28 Bold, 제목·설명 줄바꿈 없음", () => {
    render(<Harness variant="card" />);
    const option = screen.getByRole("radio", { name: "와이 설명" }).nextElementSibling;
    const [title, description] = Array.from(option?.children ?? []);
    expect(title).toHaveClass("text-[20px]", "leading-[28px]", "font-bold", "whitespace-nowrap");
    expect(title).not.toHaveClass("text-[22px]");
    expect(description).toHaveClass(
      "text-label-secondary",
      "text-[13px]",
      "leading-[18px]",
      "whitespace-nowrap",
    );
  });

  it("card 선택(Figma Grade Card `Selected=true` `602:3112`): 1.5px brand 테두리, 선택 전 투명 테두리로 자리 유지, 초점 링은 별도", () => {
    render(<Harness variant="card" />);
    const radio = screen.getByRole("radio", { name: "엑스" });
    const option = radio.nextElementSibling;
    expect(option).toHaveClass(
      "border-[1.5px]",
      "border-transparent",
      "peer-checked:border-brand",
      "h-[84px]",
    );
    expect(option).not.toHaveClass("peer-checked:ring-2", "peer-checked:ring-brand");
    expect(option).toHaveClass(
      "peer-focus-visible:ring-2",
      "peer-focus-visible:ring-brand",
      "peer-focus-visible:ring-offset-2",
    );
    fireEvent.click(radio);
    expect(radio).toBeChecked();
    expect(radio.nextElementSibling).toBe(option);
  });

  it("card: 고정 기준점 없이 내용으로 나란히/줄바꿈(묶음 flex-wrap gap 10, 카드 flex-1 basis-0, min-w-0 없음)", () => {
    render(<Harness variant="card" />);
    const group = screen.getByRole("radiogroup", { name: "고르기" });
    expect(group).toHaveClass("flex", "flex-wrap", "gap-2.5");
    expect(group.className).not.toMatch(/@container|@sm:|(^|\s)sm:flex-row|flex-col/);
    const labels = Array.from(group.children);
    expect(labels).toHaveLength(2);
    for (const label of labels) {
      expect(label.tagName).toBe("LABEL");
      expect(label).toHaveClass("flex", "flex-1", "basis-0");
      // min-w-0이 있으면 nowrap 글자보다 좁아져 넘친다 — 최소 폭은 min-content여야 줄바꿈된다.
      expect(label).not.toHaveClass("min-w-0");
    }
  });

  it.each(["pill", "chip"] as const)(
    "%s: 묶음은 그대로 flex-wrap gap-2, 라벨은 inline-flex",
    (variant) => {
      render(<Harness variant={variant} />);
      const group = screen.getByRole("radiogroup", { name: "고르기" });
      expect(group).toHaveClass("flex", "flex-wrap", "gap-2");
      expect(group).not.toHaveClass("gap-2.5");
      expect(group.firstElementChild).toHaveClass("inline-flex");
      expect(group.firstElementChild).not.toHaveClass("basis-0");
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
    // 선택 표시는 pill과 같은 채움색 — card의 1.5px 테두리는 chip에 쓰지 않는다.
    expect(option).toHaveClass("peer-checked:bg-brand");
    expect(option).not.toHaveClass("border-[1.5px]");
  });
});
