import { act, renderHook, waitFor } from "@testing-library/react";
import { StrictMode, type ReactNode } from "react";
import { MemoryRouter } from "react-router";
import type { CreditOrderStatusResponse } from "shared-types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../shared/api/ApiError";
import { NetworkError } from "../../../shared/api/NetworkError";

vi.mock("../../../shared/api/billingCredits", () => ({
  confirmCreditCheckout: vi.fn(),
  abortCreditCheckout: vi.fn(),
  fetchCreditOrder: vi.fn(),
}));

const api = await import("../../../shared/api/billingCredits");
const { useCreditCheckoutReturn } = await import("./useCreditCheckoutReturn");

const ID = `cr_${"d".repeat(32)}`;
const SUCCESS = `/billing/credits/success?paymentKey=pk&orderId=${ID}&amount=30000`;
const PROCESSING_ORDER: CreditOrderStatusResponse = {
  orderId: ID,
  status: "unknown",
  amount: 30000,
  credits: 300,
  bonusCredits: 20,
  outcome: "processing",
};
const noSleep = { sleep: () => Promise.resolve(), intervalMs: 0 };

function wrapper(url: string, strict = false) {
  return function Wrapper({ children }: { children: ReactNode }) {
    const tree = <MemoryRouter initialEntries={[url]}>{children}</MemoryRouter>;
    return strict ? <StrictMode>{tree}</StrictMode> : tree;
  };
}

beforeEach(() => {
  vi.mocked(api.confirmCreditCheckout).mockReset();
  vi.mocked(api.abortCreditCheckout).mockReset();
  vi.mocked(api.fetchCreditOrder).mockReset();
  window.sessionStorage.clear();
});

describe("useCreditCheckoutReturn", () => {
  it("StrictMode에서도 confirm 1회", async () => {
    vi.mocked(api.confirmCreditCheckout).mockResolvedValue({
      outcome: "succeeded",
      order: { orderId: ID, amount: 30000, credits: 300, bonusCredits: 20 },
      balance: { balance: 320, paidBalance: 300, bonusBalance: 20 },
    });
    const { result } = renderHook(() => useCreditCheckoutReturn("success"), { wrapper: wrapper(SUCCESS, true) });
    await waitFor(() => expect(result.current.state.kind).toBe("success"));
    expect(api.confirmCreditCheckout).toHaveBeenCalledTimes(1);
  });

  it("processing → 주문 조회 최대 10회, 넘기면 '확인이 늦어지고 있어요'(exhausted)", async () => {
    vi.mocked(api.confirmCreditCheckout).mockResolvedValue({ outcome: "processing" });
    vi.mocked(api.fetchCreditOrder).mockResolvedValue(PROCESSING_ORDER);
    const { result } = renderHook(() => useCreditCheckoutReturn("success", { poll: noSleep }), { wrapper: wrapper(SUCCESS) });
    await waitFor(() => expect(result.current.state).toEqual({ kind: "processing", exhausted: true }));
    expect(api.fetchCreditOrder).toHaveBeenCalledTimes(10);
    expect(api.confirmCreditCheckout).toHaveBeenCalledTimes(1);
  });

  it("processing 뒤 주문이 paid가 되면 성공", async () => {
    vi.mocked(api.confirmCreditCheckout).mockResolvedValue({ outcome: "processing" });
    vi.mocked(api.fetchCreditOrder)
      .mockResolvedValueOnce(PROCESSING_ORDER)
      .mockResolvedValueOnce({ ...PROCESSING_ORDER, status: "paid", outcome: "succeeded" });
    const { result } = renderHook(() => useCreditCheckoutReturn("success", { poll: noSleep }), { wrapper: wrapper(SUCCESS) });
    await waitFor(() => expect(result.current.state.kind).toBe("success"));
    expect(api.fetchCreditOrder).toHaveBeenCalledTimes(2);
  });

  it("409 credit_order_not_payable(새로고침·실패 주문) → 주문 조회 → 실패", async () => {
    vi.mocked(api.confirmCreditCheckout).mockRejectedValue(
      new ApiError("credit_order_not_payable", "결제할 수 없어요.", 409, { status: "failed" }),
    );
    vi.mocked(api.fetchCreditOrder).mockResolvedValue({ ...PROCESSING_ORDER, status: "failed", outcome: "payment_failed" });
    const { result } = renderHook(() => useCreditCheckoutReturn("success"), { wrapper: wrapper(SUCCESS) });
    await waitFor(() => expect(result.current.state).toMatchObject({ kind: "failure", next: "retry" }));
  });

  it("연결 오류 → '다시 확인'(reconfirm)으로 confirm 재전송", async () => {
    vi.mocked(api.confirmCreditCheckout)
      .mockRejectedValueOnce(new NetworkError("unreachable"))
      .mockResolvedValueOnce({
        outcome: "succeeded",
        order: { orderId: ID, amount: 30000, credits: 300, bonusCredits: 20 },
        balance: { balance: 320, paidBalance: 300, bonusBalance: 20 },
      });
    const { result } = renderHook(() => useCreditCheckoutReturn("success"), { wrapper: wrapper(SUCCESS) });
    await waitFor(() =>
      expect(result.current.state).toMatchObject({ kind: "failure", title: "충전 결과를 확인하지 못했어요", next: "reconfirm" }),
    );
    act(() => result.current.recheck());
    await waitFor(() => expect(result.current.state.kind).toBe("success"));
    expect(api.confirmCreditCheckout).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.confirmCreditCheckout).mock.calls[1]?.[0]).toEqual({ orderId: ID, paymentKey: "pk", amount: 30000 });
  });

  it("쿼리 형식이 틀리면 API 없이 실패", () => {
    const { result } = renderHook(() => useCreditCheckoutReturn("success"), {
      wrapper: wrapper("/billing/credits/success?paymentKey=pk&orderId=bad&amount=1"),
    });
    expect(result.current.state).toMatchObject({ kind: "failure", next: "retry" });
    expect(api.confirmCreditCheckout).not.toHaveBeenCalled();
  });

  it("fail: abort 응답이 paid면 주문 조회 → 성공(결제창이 늦게 실패를 알린 경우)", async () => {
    vi.mocked(api.abortCreditCheckout).mockResolvedValue({ orderId: ID, status: "paid" });
    vi.mocked(api.fetchCreditOrder).mockResolvedValue({ ...PROCESSING_ORDER, status: "paid", outcome: "succeeded" });
    const { result } = renderHook(() => useCreditCheckoutReturn("fail"), {
      wrapper: wrapper(`/billing/credits/fail?creditOrderId=${ID}&message=m`),
    });
    await waitFor(() => expect(result.current.state.kind).toBe("success"));
    expect(api.abortCreditCheckout).toHaveBeenCalledTimes(1);
  });

  it("returnTo는 남겨 둔 값(없으면 /settings)", () => {
    window.sessionStorage.setItem(
      "pocketq.creditChargeReturn",
      JSON.stringify({ [ID]: { returnTo: "/solve/pencilcanvas", savedAt: Date.now() } }),
    );
    vi.mocked(api.confirmCreditCheckout).mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useCreditCheckoutReturn("success"), { wrapper: wrapper(SUCCESS) });
    expect(result.current.returnTo).toBe("/solve/pencilcanvas");
    expect(result.current.back).toEqual({ to: "/solve/pencilcanvas", label: "문제 풀기" });
  });
});
