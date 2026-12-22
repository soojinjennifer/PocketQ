import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CreditsExhaustedDialog } from "./CreditsExhaustedDialog";

function renderDialog(overrides: Partial<{ balance: number | null; creditsPerProblem: number | null; canCharge: boolean; showBasic: boolean }> = {}) {
  const handlers = { onCharge: vi.fn(), onStartBasic: vi.fn(), onDismiss: vi.fn() };
  render(
    <CreditsExhaustedDialog balance={5} creditsPerProblem={10} canCharge showBasic {...overrides} {...handlers} />,
  );
  return handlers;
}

describe("CreditsExhaustedDialog (BILL-12D)", () => {
  it("제목·InfoRows(서버 값)·안내(설명 연결)·충전하기·Basic, 처음 포커스 X", () => {
    const handlers = renderDialog();
    const dialog = screen.getByRole("dialog", { name: "크레딧이 부족해요" });
    expect(dialog).toHaveAccessibleDescription("이미 푼 문제와 학습 기록은 계속 볼 수 있어요.");
    expect(screen.getByText("남은 크레딧").nextElementSibling).toHaveTextContent("5크레딧");
    expect(screen.getByText("문제 1개").nextElementSibling).toHaveTextContent("10크레딧");
    expect(screen.getByRole("button", { name: "닫기" })).toHaveFocus();

    const charge = screen.getByRole("button", { name: "충전하기" });
    const basic = screen.getByRole("button", { name: "Basic으로 시작하기" });
    expect(charge.compareDocumentPosition(basic) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(basic.className).toContain("self-center");
    fireEvent.click(charge);
    fireEvent.click(basic);
    expect(handlers.onCharge).toHaveBeenCalledTimes(1);
    expect(handlers.onStartBasic).toHaveBeenCalledTimes(1);
  });

  it("12D-b: Basic 버튼 없음", () => {
    renderDialog({ showBasic: false });
    expect(screen.getByRole("button", { name: "충전하기" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Basic으로 시작하기" })).not.toBeInTheDocument();
  });

  it("충전 닫힘 + Basic 닫힘: 버튼은 X뿐, 모르는 값의 행은 그리지 않는다", () => {
    renderDialog({ canCharge: false, showBasic: false, balance: null, creditsPerProblem: null });
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.queryByText("남은 크레딧")).not.toBeInTheDocument();
    expect(screen.queryByText("문제 1개")).not.toBeInTheDocument();
    expect(screen.getByText("지금은 크레딧을 충전할 수 없어요. 이미 푼 문제와 학습 기록은 계속 볼 수 있어요.")).toBeInTheDocument();
  });

  it("충전 열림이면 충전 닫힘 문구가 없다", () => {
    renderDialog();
    expect(screen.queryByText(/지금은 크레딧을 충전할 수 없어요/)).not.toBeInTheDocument();
  });

  it("X·Escape → onDismiss", () => {
    const handlers = renderDialog();
    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(handlers.onDismiss).toHaveBeenCalledTimes(2);
  });
});
