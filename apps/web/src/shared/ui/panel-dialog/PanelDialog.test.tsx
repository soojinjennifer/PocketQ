import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PanelDialog } from "./PanelDialog";

function renderDialog(props: { closeDisabled?: boolean; titleId?: string } = {}) {
  const onClose = vi.fn();
  render(
    <PanelDialog title="제목" describedBy="desc" onClose={onClose} {...props}>
      <p id="desc">설명</p>
    </PanelDialog>,
  );
  return onClose;
}

describe("PanelDialog", () => {
  it("role=dialog·aria-modal·제목 h2 연결·설명 연결, 처음 포커스는 닫기", () => {
    renderDialog();

    const dialog = screen.getByRole("dialog", { name: "제목" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAccessibleDescription("설명");
    expect(screen.getByRole("heading", { level: 2, name: "제목" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "닫기" })).toHaveFocus();
  });

  it("titleId를 넘기면 제목 id로 쓴다", () => {
    renderDialog({ titleId: "given-title" });

    expect(screen.getByRole("heading", { level: 2, name: "제목" })).toHaveAttribute("id", "given-title");
    expect(screen.getByRole("dialog")).toHaveAttribute("aria-labelledby", "given-title");
  });

  it("X와 Escape로 onClose, 배경 클릭으로는 닫지 않는다", () => {
    const onClose = renderDialog();

    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("dialog").parentElement as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("closeDisabled면 X 비활성, Escape 무시", () => {
    const onClose = renderDialog({ closeDisabled: true });

    const close = screen.getByRole("button", { name: "닫기" });
    expect(close).toBeDisabled();
    fireEvent.click(close);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });
});
