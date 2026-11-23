import type { CheckoutResult } from "shared-types";
import { describe, expect, it, vi } from "vitest";
import { pollWhileProcessing } from "./pollCheckoutResult";

const PROCESSING: CheckoutResult = { outcome: "processing" };
const SUCCEEDED: CheckoutResult = {
  outcome: "succeeded",
  subscription: { currentPeriodEnd: "x", nextBillingDate: "2027-01-14" },
};

describe("pollWhileProcessing", () => {
  it("processing이면 3초 간격으로 다시 보내고, 끝나면 그 결과를 돌려준다", async () => {
    const call = vi
      .fn<() => Promise<CheckoutResult>>()
      .mockResolvedValueOnce(PROCESSING)
      .mockResolvedValueOnce(PROCESSING)
      .mockResolvedValueOnce(SUCCEEDED);
    const sleep = vi.fn(() => Promise.resolve());
    const onProcessing = vi.fn();
    const outcome = await pollWhileProcessing(call, {
      isCancelled: () => false,
      sleep,
      onProcessing,
    });
    expect(outcome).toEqual({ kind: "settled", result: SUCCEEDED });
    expect(call).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(3_000);
    expect(onProcessing).toHaveBeenCalledTimes(2);
  });

  it("최대 10회(첫 요청 포함) 뒤에는 exhausted로 멈춘다", async () => {
    const call = vi.fn(() => Promise.resolve(PROCESSING));
    const outcome = await pollWhileProcessing(call, {
      isCancelled: () => false,
      sleep: () => Promise.resolve(),
    });
    expect(outcome.kind).toBe("exhausted");
    expect(call).toHaveBeenCalledTimes(10);
  });

  it("화면을 떠나면 더 보내지 않는다", async () => {
    let cancelled = false;
    const call = vi.fn(() => {
      cancelled = true;
      return Promise.resolve(PROCESSING);
    });
    const outcome = await pollWhileProcessing(call, {
      isCancelled: () => cancelled,
      sleep: () => Promise.resolve(),
    });
    expect(outcome.kind).toBe("cancelled");
    expect(call).toHaveBeenCalledTimes(1);
  });
});
