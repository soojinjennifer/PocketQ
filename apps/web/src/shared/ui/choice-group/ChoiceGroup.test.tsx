import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { ChoiceGroup } from "./ChoiceGroup";

function Harness({ variant }: { variant: "card" | "pill" }) {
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
  it.each(["card", "pill"] as const)(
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
});
