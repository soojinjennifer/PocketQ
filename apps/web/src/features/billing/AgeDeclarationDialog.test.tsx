import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { useState } from "react";
import type { AgeDeclaration, AgeDeclarationResponse } from "shared-types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../shared/api/ApiError";

vi.mock("../../shared/api/billingCheckout", () => ({ postAgeDeclaration: vi.fn() }));

const { postAgeDeclaration } = await import("../../shared/api/billingCheckout");
const { AgeDeclarationDialog } = await import("./AgeDeclarationDialog");

const TITLE = "구독을 시작하기 전에 나이를 확인할게요";

function saved(declaration: AgeDeclaration): AgeDeclarationResponse {
  return { declaration, declaredAt: "2026-12-30T00:00:00.000Z" };
}

/** 팝업만 닫을 수 있는 바깥 토글 — 라우터는 그대로 두고 팝업만 언마운트한다. */
function Harness() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen(false)}>
        바깥에서 닫기
      </button>
      {open ? <AgeDeclarationDialog onDismiss={() => {}} /> : null}
    </>
  );
}

function renderDialog(onDismiss = vi.fn()) {
  const utils = render(
    <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
      <Routes>
        <Route path="/solve/pencilcanvas" element={<AgeDeclarationDialog onDismiss={onDismiss} />} />
        <Route path="/billing/subscribe" element={<p>구독 신청 화면</p>} />
      </Routes>
    </MemoryRouter>,
  );
  return { onDismiss, ...utils };
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (reason: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.mocked(postAgeDeclaration).mockReset();
});

describe("AgeDeclarationDialog", () => {
  it("제목·설명·선택 두 개·다음(비활성), 처음 포커스는 닫기", () => {
    renderDialog();

    const dialog = screen.getByRole("dialog", { name: TITLE });
    expect(dialog).toHaveAccessibleDescription("만 19세 미만은 지금 결제할 수 없어요. 만 19세 미만으로 고르면 나중에 바꿀 수 없어요.");
    expect(screen.getByRole("radiogroup", { name: TITLE })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /만 19세 이상이에요/ })).not.toBeChecked();
    expect(screen.getByRole("radio", { name: /만 19세 미만이에요/ })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "다음" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "닫기" })).toHaveFocus();
  });

  it("19+ 저장 → POST 1회 → /billing/subscribe, onDismiss는 부르지 않는다", async () => {
    vi.mocked(postAgeDeclaration).mockResolvedValue(saved("adult_19_plus"));
    const { onDismiss } = renderDialog();

    fireEvent.click(screen.getByRole("radio", { name: /만 19세 이상이에요/ }));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));

    expect(await screen.findByText("구독 신청 화면")).toBeInTheDocument();
    expect(postAgeDeclaration).toHaveBeenCalledTimes(1);
    expect(postAgeDeclaration).toHaveBeenCalledWith("adult_19_plus");
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("저장 실패 → 팝업 안 서버 문구, 다시 시도할 수 있다", async () => {
    vi.mocked(postAgeDeclaration)
      .mockRejectedValueOnce(new ApiError("internal_error", "잠시 후 다시 시도해 주세요.", 500))
      .mockResolvedValueOnce(saved("minor_under_19"));
    renderDialog();

    fireEvent.click(screen.getByRole("radio", { name: /만 19세 미만이에요/ }));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("잠시 후 다시 시도해 주세요.");
    expect(screen.getByRole("dialog", { name: TITLE })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "다음" })).not.toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    expect(await screen.findByText("구독 신청 화면")).toBeInTheDocument();
    expect(postAgeDeclaration).toHaveBeenCalledTimes(2);
  });

  it("저장 실패 → 비활성으로 빠졌던 포커스가 다시 '다음'으로 돌아온다", async () => {
    const pending = deferred<AgeDeclarationResponse>();
    vi.mocked(postAgeDeclaration).mockReturnValue(pending.promise);
    renderDialog();

    fireEvent.click(screen.getByRole("radio", { name: /만 19세 이상이에요/ }));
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
      pending.reject(new ApiError("internal_error", "잠시 후 다시 시도해 주세요.", 500));
      await pending.promise.catch(() => {});
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("잠시 후 다시 시도해 주세요.");
    expect(next).not.toBeDisabled();
    expect(next).toHaveFocus();
  });

  it("미성년 → 성인 재신고 409: 팝업 안에 서버 문구, 이동하지 않는다", async () => {
    vi.mocked(postAgeDeclaration).mockRejectedValueOnce(
      new ApiError("conflict", "만 19세 미만으로 신고한 계정은 다시 바꿀 수 없어요.", 409),
    );
    const { onDismiss } = renderDialog();

    fireEvent.click(screen.getByRole("radio", { name: /만 19세 이상이에요/ }));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));

    const dialog = screen.getByRole("dialog", { name: TITLE });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "만 19세 미만으로 신고한 계정은 다시 바꿀 수 없어요.",
    );
    expect(dialog).toContainElement(screen.getByRole("alert"));
    expect(screen.queryByText("구독 신청 화면")).toBeNull();
    expect(postAgeDeclaration).toHaveBeenCalledTimes(1);
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("저장 중: X·Escape·선택·다음 비활성, 이중 제출 없음", async () => {
    const pending = deferred<AgeDeclarationResponse>();
    vi.mocked(postAgeDeclaration).mockReturnValue(pending.promise);
    const { onDismiss } = renderDialog();

    fireEvent.click(screen.getByRole("radio", { name: /만 19세 이상이에요/ }));
    const next = screen.getByRole("button", { name: "다음" });
    fireEvent.click(next);
    fireEvent.click(next);

    expect(next).toBeDisabled();
    expect(screen.getByRole("button", { name: "닫기" })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /만 19세 미만이에요/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onDismiss).not.toHaveBeenCalled();
    expect(postAgeDeclaration).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve(saved("adult_19_plus"));
      await pending.promise;
    });
    expect(await screen.findByText("구독 신청 화면")).toBeInTheDocument();
  });

  it("닫힌(언마운트) 뒤 도착한 성공 응답으로는 이동하지 않는다", async () => {
    const pending = deferred<AgeDeclarationResponse>();
    vi.mocked(postAgeDeclaration).mockReturnValue(pending.promise);
    render(
      <MemoryRouter initialEntries={["/solve/pencilcanvas"]}>
        <Routes>
          <Route path="/solve/pencilcanvas" element={<Harness />} />
          <Route path="/billing/subscribe" element={<p>구독 신청 화면</p>} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("radio", { name: /만 19세 이상이에요/ }));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    fireEvent.click(screen.getByRole("button", { name: "바깥에서 닫기" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    await act(async () => {
      pending.resolve(saved("adult_19_plus"));
      await pending.promise;
    });
    expect(screen.queryByText("구독 신청 화면")).toBeNull();
    expect(screen.getByRole("button", { name: "바깥에서 닫기" })).toBeInTheDocument();
  });

  it("X와 Escape → onDismiss, POST 없음", () => {
    const { onDismiss } = renderDialog();

    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onDismiss).toHaveBeenCalledTimes(2);
    expect(postAgeDeclaration).not.toHaveBeenCalled();
  });
});
