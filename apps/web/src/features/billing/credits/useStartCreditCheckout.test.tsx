import { act, renderHook } from "@testing-library/react";
import type { CreditCheckoutPreviewOpen } from "shared-types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../shared/api/ApiError";

vi.mock("../../../shared/api/billingCredits", () => ({
  startCreditCheckout: vi.fn(),
  abortCreditCheckout: vi.fn(),
}));
const requestPayment = vi.fn<(request: unknown) => Promise<void>>();
vi.mock("../tossSdk", () => ({
  loadTossPayments: vi.fn(() => Promise.resolve({ payment: () => ({ requestPayment }) })),
}));

const api = await import("../../../shared/api/billingCredits");
const { useStartCreditCheckout } = await import("./useStartCreditCheckout");

const ID = `cr_${"e".repeat(32)}`;
const PACK = { id: "credit_30000", name: "B", amount: 30000, credits: 300, bonusCredits: 20, totalCredits: 320, problems: 32 };
const PREVIEW = {
  creditsPerProblem: 10,
  termsVersion: "t",
  pricingVersion: "p",
} as CreditCheckoutPreviewOpen;
const SESSION = {
  orderId: ID,
  amount: 30000,
  orderName: "B",
  customerKey: "c",
  clientKey: "test_ck",
  successUrl: "https://app.test/billing/credits/success",
  failUrl: `https://app.test/billing/credits/fail?creditOrderId=${ID}`,
};

beforeEach(() => {
  vi.mocked(api.startCreditCheckout).mockReset();
  vi.mocked(api.abortCreditCheckout).mockReset().mockResolvedValue({ orderId: ID, status: "failed" });
  requestPayment.mockReset().mockResolvedValue(undefined);
});

function setup() {
  const onStepChanged = vi.fn();
  const onConditionsChanged = vi.fn();
  const hook = renderHook(() => useStartCreditCheckout({ onStepChanged, onConditionsChanged }));
  return { ...hook, onStepChanged, onConditionsChanged };
}

describe("useStartCreditCheckout", () => {
  it("연타해도 start 1회", async () => {
    let resolve!: (value: typeof SESSION) => void;
    vi.mocked(api.startCreditCheckout).mockReturnValue(new Promise((r) => (resolve = r)));
    const { result } = setup();
    let first!: Promise<void>;
    act(() => {
      first = result.current.start({ preview: PREVIEW, pack: PACK, returnTo: "/settings" });
      void result.current.start({ preview: PREVIEW, pack: PACK, returnTo: "/settings" });
    });
    expect(result.current.status).toBe("starting");
    await act(async () => {
      resolve(SESSION);
      await first;
    });
    expect(api.startCreditCheckout).toHaveBeenCalledTimes(1);
    expect(requestPayment).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe("idle");
  });

  it("start 응답 금액이 화면과 다르면 결제창을 열지 않고 주문을 닫고 조건 재조회", async () => {
    vi.mocked(api.startCreditCheckout).mockResolvedValue({ ...SESSION, amount: 33000 });
    const { result, onConditionsChanged } = setup();
    await act(() => result.current.start({ preview: PREVIEW, pack: PACK, returnTo: "/settings" }));
    expect(requestPayment).not.toHaveBeenCalled();
    expect(api.abortCreditCheckout).toHaveBeenCalledWith({ creditOrderId: ID });
    expect(onConditionsChanged).toHaveBeenCalledTimes(1);
    expect(result.current.error).toContain("충전 금액이 바뀌었어요");
  });

  it("단계가 바뀌는 오류(승인 중 주문·연령·보호자·충전권 없음·닫힘)는 미리보기 재조회", async () => {
    const errors = [
      new ApiError("conflict", "승인 중", 409, { reason: "credit_payment_in_progress" }),
      new ApiError("age_declaration_required", "연령", 409),
      new ApiError("guardian_consent_required", "보호자", 403),
      new ApiError("credit_pack_not_found", "없음", 404),
      new ApiError("credits_disabled", "닫힘", 403),
    ];
    const { result, onStepChanged, onConditionsChanged } = setup();
    for (const error of errors) {
      vi.mocked(api.startCreditCheckout).mockRejectedValueOnce(error);
      await act(() => result.current.start({ preview: PREVIEW, pack: PACK, returnTo: "/settings" }));
      expect(result.current.error).toBe(error.message);
    }
    expect(onStepChanged).toHaveBeenCalledTimes(errors.length);
    expect(onConditionsChanged).not.toHaveBeenCalled();
  });

  it("그 밖의 conflict는 문구만(재조회 없음)", async () => {
    vi.mocked(api.startCreditCheckout).mockRejectedValue(new ApiError("conflict", "다른 충돌", 409));
    const { result, onStepChanged } = setup();
    await act(() => result.current.start({ preview: PREVIEW, pack: PACK, returnTo: "/settings" }));
    expect(onStepChanged).not.toHaveBeenCalled();
    expect(result.current.error).toBe("다른 충돌");
  });
});
