import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { ConsentChecklist, type ConsentChecklistRow } from "./ConsentChecklist";

type Key = "a" | "b";
const ROWS: readonly ConsentChecklistRow<Key>[] = [
  { key: "a", label: "첫째에 동의합니다" },
  { key: "b", label: "둘째에 동의합니다", link: { href: "/terms.html", documentName: "이용약관" } },
];

function Harness({ variant }: { variant?: "boxed" | "plain" }) {
  const [value, setValue] = useState<Record<Key, boolean>>({ a: false, b: false });
  return (
    <ConsentChecklist
      rows={ROWS}
      value={value}
      onChange={setValue}
      legend="구독 동의 (모두 필수)"
      variant={variant}
      hintId="hint"
      hintText="둘 다 동의"
    />
  );
}

describe("shared ConsentChecklist (F9)", () => {
  it("plain: 배경·구분선 없이 fieldset + legend, 미리 체크 없음, 링크를 눌러도 체크되지 않는다", () => {
    const { container } = render(<Harness variant="plain" />);
    const group = screen.getByRole("group", { name: "구독 동의 (모두 필수)" });
    expect(group).not.toHaveClass("bg-bg-elevated");
    expect(container.querySelector(".bg-separator")).toBeNull();
    const a = screen.getByRole("checkbox", { name: "(필수) 첫째에 동의합니다" });
    const b = screen.getByRole("checkbox", { name: "(필수) 둘째에 동의합니다" });
    expect(a).not.toBeChecked();
    expect(b).not.toBeChecked();
    fireEvent.click(screen.getByRole("link", { name: "이용약관 보기 (새 탭)" }));
    expect(b).not.toBeChecked();
    fireEvent.click(screen.getByText("첫째에 동의합니다"));
    expect(a).toBeChecked();
    expect(screen.getByText("둘 다 동의")).toHaveAttribute("id", "hint");
  });

  it("boxed(기본): 카드 배경과 행 사이 구분선", () => {
    const { container } = render(<Harness />);
    expect(screen.getByRole("group")).toHaveClass("bg-bg-elevated", "rounded-[14px]");
    expect(container.querySelectorAll(".bg-separator")).toHaveLength(1);
  });

  it("requirement none·description: (필수) 표기 없이, 설명을 체크박스 설명으로 연결한다", () => {
    function Optional() {
      const [value, setValue] = useState<Record<Key, boolean>>({ a: false, b: false });
      return (
        <ConsentChecklist
          rows={[
            { key: "a", label: "첫째", requirement: "none", description: "거부하면 첫째 기능을 쓸 수 없어요." },
            { key: "b", label: "둘째", requirement: "none" },
          ]}
          value={value}
          onChange={setValue}
          legend="선택 동의"
          variant="plain"
        />
      );
    }
    render(<Optional />);
    expect(screen.queryByText("(필수)")).toBeNull();
    expect(screen.getByRole("checkbox", { name: "첫째" })).toHaveAccessibleDescription("거부하면 첫째 기능을 쓸 수 없어요.");
    expect(screen.getByRole("checkbox", { name: "둘째" })).not.toHaveAttribute("aria-describedby");
  });

  it("requirement optional: (선택) 표기를 secondary로 붙이고 이름에 포함한다", () => {
    render(
      <ConsentChecklist
        rows={[
          { key: "a", label: "첫째" },
          { key: "b", label: "둘째", requirement: "optional" },
        ]}
        value={{ a: false, b: false }}
        onChange={() => undefined}
        legend="섞인 동의"
        variant="plain"
      />,
    );
    expect(screen.getByRole("checkbox", { name: "(필수) 첫째" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "(선택) 둘째" })).toBeInTheDocument();
    expect(screen.getByText("(선택)")).toHaveClass("text-label-secondary", "font-[590]");
  });
});
