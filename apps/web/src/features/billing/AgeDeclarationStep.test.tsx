import { act, fireEvent, render, screen } from "@testing-library/react";
import type { AgeDeclaration } from "shared-types";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../../shared/api/ApiError";
import { AgeDeclarationStep } from "./AgeDeclarationStep";

describe("AgeDeclarationStep", () => {
  it("저장 실패 → 오류 문구와 함께 포커스가 '다음'으로 돌아온다", async () => {
    let rejectSave: (reason: unknown) => void = () => {};
    const saving = new Promise<void>((_, reject) => {
      rejectSave = reject;
    });
    const onSubmit = vi.fn<(declaration: AgeDeclaration) => Promise<void>>().mockReturnValue(saving);
    render(<AgeDeclarationStep onSubmit={onSubmit} />);

    fireEvent.click(screen.getByRole("radio", { name: /만 19세 미만이에요/ }));
    const next = screen.getByRole("button", { name: "다음" });
    next.focus();
    fireEvent.click(next);
    expect(next).toBeDisabled();
    // 브라우저는 포커스된 버튼이 disabled가 되면 포커스를 body로 보낸다. jsdom은 이를 하지 않고
    // disabled 요소의 blur()도 무시하므로, 잠깐 속성을 떼고 blur해 같은 상태를 재현한다.
    next.removeAttribute("disabled");
    next.blur();
    next.setAttribute("disabled", "");
    expect(document.body).toHaveFocus();

    await act(async () => {
      rejectSave(new ApiError("internal_error", "잠시 후 다시 시도해 주세요.", 500));
      await saving.catch(() => {});
    });

    expect(screen.getByRole("alert")).toHaveTextContent("잠시 후 다시 시도해 주세요.");
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith("minor_under_19");
    expect(next).not.toBeDisabled();
    expect(next).toHaveFocus();
  });
});
