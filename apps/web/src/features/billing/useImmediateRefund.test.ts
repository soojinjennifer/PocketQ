import { act, renderHook } from "@testing-library/react";
import type { BillingRefundQuoteResponse, CancelImmediateResponse } from "shared-types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../shared/api/ApiError";

vi.mock("../../shared/api/billingManage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shared/api/billingManage")>();
  return { changedRefundQuote: actual.changedRefundQuote, fetchRefundQuote: vi.fn(), cancelImmediately: vi.fn() };
});

const api = await import("../../shared/api/billingManage");
const { QUOTE_CHANGED_MESSAGE, useImmediateRefund } = await import("./useImmediateRefund");

const QUOTE: BillingRefundQuoteResponse = {
  amount: 13000,
  basis: "prorated",
  remainingSeconds: 1_000_000,
  periodEnd: "2027-02-15T15:00:00.000Z",
  periodLastDay: "2027-02-15",
  quotedAt: "2027-01-25T03:00:00.000Z",
  fullRefundDeadline: "2027-01-22T15:00:00.000Z",
  refundMethod: "card_cancel",
  card: null,
};

const RESULT: CancelImmediateResponse = {
  status: "refunded",
  requestedAt: "2027-01-27T03:00:00.000Z",
  amount: 12000,
  basis: "prorated",
  remainingSeconds: 900_000,
  refundStatus: "done",
  message: "완료",
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("useImmediateRefund", () => {
  it("견적을 불러오는 중에 닫은 뒤 늦게 온 견적 응답은 버린다(팝업이 다시 열리지 않는다)", async () => {
    const late = deferred<BillingRefundQuoteResponse>();
    vi.mocked(api.fetchRefundQuote).mockReturnValueOnce(late.promise);
    const onSettled = vi.fn();
    const { result } = renderHook(() => useImmediateRefund(onSettled));

    act(() => result.current.open());
    expect(result.current.state.kind).toBe("loading");
    act(() => result.current.close());
    expect(result.current.state.kind).toBe("closed");

    await act(async () => {
      late.resolve(QUOTE);
      await late.promise;
    });
    expect(result.current.state.kind).toBe("closed");
    act(() => result.current.submit());
    expect(api.cancelImmediately).not.toHaveBeenCalled();
    expect(onSettled).not.toHaveBeenCalled();
  });

  it("닫은 뒤 늦게 온 견적 오류도 버리고, 다시 열면 새 응답만 반영한다", async () => {
    const stale = deferred<BillingRefundQuoteResponse>();
    vi.mocked(api.fetchRefundQuote).mockReturnValueOnce(stale.promise).mockResolvedValueOnce(QUOTE);
    const { result } = renderHook(() => useImmediateRefund(vi.fn()));

    act(() => result.current.open());
    act(() => result.current.close());
    await act(async () => {
      result.current.open();
      await Promise.resolve();
    });
    expect(result.current.state).toMatchObject({ kind: "quote", quote: QUOTE });

    await act(async () => {
      stale.reject(new ApiError("internal_error", "늦은 오류", 500));
      await stale.promise.catch(() => undefined);
    });
    expect(result.current.state).toMatchObject({ kind: "quote", quote: QUOTE });
  });

  it("신청에 본 견적(금액·근거)을 보내고, 409 quote_changed면 새 견적 + 안내로 다시 확인받는다(같은 키)", async () => {
    const fresh: BillingRefundQuoteResponse = { ...QUOTE, amount: 12000, quotedAt: "2027-01-27T03:00:00.000Z" };
    vi.mocked(api.fetchRefundQuote).mockResolvedValueOnce(QUOTE);
    vi.mocked(api.cancelImmediately)
      .mockRejectedValueOnce(new ApiError("quote_changed", "바뀜", 409, { quote: fresh }))
      .mockResolvedValueOnce(RESULT);
    const { result } = renderHook(() => useImmediateRefund(vi.fn()));

    await act(async () => {
      result.current.open();
      await Promise.resolve();
    });
    await act(async () => {
      result.current.submit();
      await Promise.resolve();
    });
    expect(result.current.state).toEqual({ kind: "quote", quote: fresh, submitting: false, error: QUOTE_CHANGED_MESSAGE });

    await act(async () => {
      result.current.submit();
      await Promise.resolve();
    });
    expect(result.current.state).toEqual({ kind: "done", result: RESULT });
    const calls = vi.mocked(api.cancelImmediately).mock.calls;
    expect(calls[0]?.[1]).toEqual({ amount: 13000, basis: "prorated" });
    expect(calls[1]?.[1]).toEqual({ amount: 12000, basis: "prorated" });
    expect(calls[0]?.[0]).toBe(calls[1]?.[0]);
  });

  it("409가 아니면 서버가 확정한 금액(견적보다 조금 적어도)을 결과로 쓴다", async () => {
    vi.mocked(api.fetchRefundQuote).mockResolvedValueOnce(QUOTE);
    vi.mocked(api.cancelImmediately).mockResolvedValueOnce({ ...RESULT, amount: 12990 });
    const { result } = renderHook(() => useImmediateRefund(vi.fn()));
    await act(async () => {
      result.current.open();
      await Promise.resolve();
    });
    await act(async () => {
      result.current.submit();
      await Promise.resolve();
    });
    expect(result.current.state).toMatchObject({ kind: "done", result: { amount: 12990 } });
  });
});
