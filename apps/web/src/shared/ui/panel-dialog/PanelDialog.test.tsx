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

  it("기본(onClose 있음) DOM 불변: 카드 tabindex·가운데 정렬·outline 없음, 머리 행이 첫 자식", () => {
    renderDialog();

    const dialog = screen.getByRole("dialog");
    expect(dialog).not.toHaveAttribute("tabindex");
    expect(dialog.className).toBe(
      "flex w-full flex-col gap-4 rounded-[16px] bg-bg-elevated p-6 w-full max-w-[560px] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain",
    );
    expect(dialog.firstElementChild).toContainElement(screen.getByRole("heading", { level: 2 }));
  });

  it("오버레이는 h-dvh(inset-0 아님)", () => {
    renderDialog();

    const overlay = screen.getByRole("dialog").parentElement as HTMLElement;
    expect(overlay).toHaveClass("fixed", "h-dvh", "bg-black/40");
    expect(overlay).not.toHaveClass("inset-0");
  });

  it("onClose가 없으면 X·Escape 없음, 첫 포커스는 카드 안 첫 활성 버튼", () => {
    render(
      <PanelDialog title="대기">
        <button type="button" disabled>
          다시 보내기
        </button>
        <button type="button">정보 수정</button>
      </PanelDialog>,
    );

    expect(screen.queryByRole("button", { name: "닫기" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "정보 수정" })).toHaveFocus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "대기" })).toBeInTheDocument();
  });

  it("onClose가 없고 활성 버튼도 없으면 카드 자체(tabIndex=-1)에 포커스", () => {
    render(
      <PanelDialog title="처리 중">
        <button type="button" disabled>
          결제하기
        </button>
      </PanelDialog>,
    );

    const dialog = screen.getByRole("dialog", { name: "처리 중" });
    expect(dialog).toHaveAttribute("tabindex", "-1");
    expect(dialog).toHaveClass("outline-none");
    expect(dialog).toHaveFocus();
  });

  it("align=center + media: 카드 글자 가운데, 그림은 제목 위(스크린리더에서 숨김)", () => {
    render(
      <PanelDialog title="처리 중" align="center" media={<img alt="" data-testid="logo" />}>
        <p>설명</p>
      </PanelDialog>,
    );

    const dialog = screen.getByRole("dialog", { name: "처리 중" });
    expect(dialog).toHaveClass("text-center");
    const media = screen.getByTestId("logo").parentElement as HTMLElement;
    expect(media).toHaveAttribute("aria-hidden", "true");
    expect(media).toHaveClass("flex", "justify-center");
    expect(dialog.firstElementChild).toBe(media);
    expect(media.nextElementSibling).toContainElement(screen.getByRole("heading", { level: 2, name: "처리 중" }));
  });
});
