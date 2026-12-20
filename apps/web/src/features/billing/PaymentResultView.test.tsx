import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { PaymentResultView, type PaymentResultViewProps } from "./PaymentResultView";

function renderView(props: PaymentResultViewProps) {
  const router = createMemoryRouter(
    [
      { path: "/billing/checkout/success", element: <PaymentResultView {...props} /> },
      { path: "/solve/pencilcanvas", element: <p>풀이</p> },
    ],
    { initialEntries: ["/billing/checkout/success"] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

describe("PaymentResultView success — 추가형 문구 prop", () => {
  it("prop이 없으면 Basic 구독 성공 그대로(제목·다음 결제일·'문제 풀기' → /solve/pencilcanvas replace)", async () => {
    const router = renderView({ kind: "success", nextBillingDate: "2027-01-29" });
    const dialog = screen.getByRole("dialog", { name: "Basic 구독이 시작되었어요" });
    expect(dialog).toHaveAccessibleDescription("다음 결제일은 2027년 1월 29일이에요.");
    const button = screen.getByRole("button", { name: "문제 풀기" });
    expect(button).toHaveFocus();
    fireEvent.click(button);
    await waitFor(() => expect(router.state.location.pathname).toBe("/solve/pencilcanvas"));
    expect(router.state.historyAction).toBe("REPLACE");
  });

  it("크레딧 충전(12C 임시): 제목·설명·버튼·동작을 바꿀 수 있다", () => {
    const onAction = vi.fn();
    renderView({ kind: "success", title: "크레딧을 충전했어요", description: "100크레딧을 충전했어요.", actionLabel: "확인", onAction });
    expect(screen.getByRole("dialog", { name: "크레딧을 충전했어요" })).toHaveAccessibleDescription("100크레딧을 충전했어요.");
    fireEvent.click(screen.getByRole("button", { name: "확인" }));
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("처리 중(7A): 문구 prop으로 누른 버튼 이름 그대로", () => {
    renderView({ kind: "processing", actionLabel: "동의하고 결제하기" });
    expect(screen.getByRole("button", { name: "동의하고 결제하기" })).toBeDisabled();
  });
});
