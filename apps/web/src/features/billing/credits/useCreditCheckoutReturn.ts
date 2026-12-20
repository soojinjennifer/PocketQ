import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import type { CreditOrderStatusResponse } from "shared-types";
import { ApiError } from "../../../shared/api/ApiError";
import { abortCreditCheckout, confirmCreditCheckout, fetchCreditOrder } from "../../../shared/api/billingCredits";
import { isNetworkError } from "../../../shared/api/NetworkError";
import { billingErrorMessage } from "../billingErrors";
import { pollWhileProcessing, type PollOptions } from "../pollCheckoutResult";
import { creditReturnBack, recallCreditReturn } from "./creditChargeReturn";
import {
  abortNeedsOrderCheck,
  CREDIT_RESULT_COPY,
  failureState,
  fromCreditOrder,
  fromCreditResult,
  isOrderSettled,
  parseCreditFailQuery,
  parseCreditSuccessQuery,
  type CreditReturnState,
} from "./creditReturnResult";

export type CreditReturnMode = "success" | "fail";

/** 주문 조회를 `pollWhileProcessing`이 다시 묻도록 outcome으로 감싼다. */
interface PolledOrder {
  outcome: "processing" | "settled";
  order: CreditOrderStatusResponse;
}

interface CreditReturnOptions {
  /** 테스트용 — 재확인 간격·대기. */
  poll?: Pick<PollOptions<PolledOrder>, "sleep" | "intervalMs" | "maxAttempts">;
}

/**
 * 토스 결제창에서 돌아온 화면(12C `/billing/credits/success|fail`). 이 훅은 `ProtectedRoute` 안(로그인 확인 뒤)에서만 렌더된다.
 * - success: 쿼리(orderId `cr_`+32hex·정수 amount·paymentKey)를 검사하고 confirm을 **한 번만** 보낸다(ref — StrictMode 이중 effect에도 1회).
 *   processing이면 주문 조회를 3초 간격 최대 10회(`pollWhileProcessing`), 넘기면 7A "확인이 늦어지고 있어요". 409 `credit_order_not_payable`
 *   (새로고침·환불된 주문)이면 주문을 조회해 실패/취소된 결제를 보여 준다. 연결 오류는 "다시 확인"으로 confirm을 다시 보낸다(서버 멱등).
 * - fail: creditOrderId 형식이 맞으면 abort 1회. 응답이 paid·confirming·unknown이면 주문 조회·폴링, 아니면 실패(토스 message 글자 그대로).
 *   형식이 틀리면 API를 부르지 않고 실패만 보여 준다.
 * 돌아갈 곳은 결제창을 열 때 남긴 returnTo(없거나 30분 지나면 `/settings`).
 */
export function useCreditCheckoutReturn(
  mode: CreditReturnMode,
  options: CreditReturnOptions = {},
): {
  state: CreditReturnState;
  returnTo: string;
  back: { to: string; label: string };
  orderId: string | null;
  recheck: () => void;
} {
  const [searchParams] = useSearchParams();
  const query = searchParams.toString();
  const success = useMemo(() => (mode === "success" ? parseCreditSuccessQuery(new URLSearchParams(query)) : null), [mode, query]);
  const fail = useMemo(() => (mode === "fail" ? parseCreditFailQuery(new URLSearchParams(query)) : null), [mode, query]);
  const orderId = success?.orderId ?? fail?.abort?.creditOrderId ?? null;
  const tossMessage = fail?.message ?? null;
  const [returnTo] = useState(() => recallCreditReturn(orderId));

  const [state, setState] = useState<CreditReturnState>(() => {
    if (mode === "success" && !success) return failureState(CREDIT_RESULT_COPY.invalidMessage);
    if (mode === "fail" && !fail?.abort) return failureState(tossMessage || CREDIT_RESULT_COPY.failureMessage);
    return { kind: "processing", exhausted: false };
  });

  const startedRef = useRef(false);
  const mountedRef = useRef(false);
  const { poll } = options;

  const pollOrder = useCallback(
    async (id: string, fallbackMessage: string | null) => {
      const outcome = await pollWhileProcessing<PolledOrder>(
        async () => {
          const order = await fetchCreditOrder(id);
          return { outcome: isOrderSettled(order) ? "settled" : "processing", order };
        },
        { ...poll, isCancelled: () => !mountedRef.current },
      );
      if (outcome.kind === "cancelled") return;
      setState(outcome.kind === "exhausted" ? { kind: "processing", exhausted: true } : fromCreditOrder(outcome.result.order, fallbackMessage));
    },
    [poll],
  );

  const handleError = useCallback((error: unknown) => {
    if (!mountedRef.current) return;
    if (isNetworkError(error)) {
      setState(failureState(billingErrorMessage(error, CREDIT_RESULT_COPY.failureMessage), "reconfirm", CREDIT_RESULT_COPY.checkFailedTitle));
      return;
    }
    setState(failureState(billingErrorMessage(error, CREDIT_RESULT_COPY.failureMessage)));
  }, []);

  const runSuccess = useCallback(async () => {
    if (!success) return;
    try {
      const result = await confirmCreditCheckout(success);
      if (!mountedRef.current) return;
      if (result.outcome === "processing") {
        setState({ kind: "processing", exhausted: false });
        await pollOrder(success.orderId, null);
        return;
      }
      setState(fromCreditResult(result));
    } catch (error) {
      if (error instanceof ApiError && error.code === "credit_order_not_payable") {
        try {
          await pollOrder(success.orderId, null);
        } catch (orderError) {
          handleError(orderError);
        }
        return;
      }
      handleError(error);
    }
  }, [handleError, pollOrder, success]);

  const runFail = useCallback(async () => {
    const abort = fail?.abort;
    if (!abort) return;
    try {
      const response = await abortCreditCheckout(abort);
      if (!mountedRef.current) return;
      if (response.status === "canceled" || response.status === "partial_canceled") {
        setState({ kind: "refunded" });
        return;
      }
      if (abortNeedsOrderCheck(response.status)) {
        await pollOrder(abort.creditOrderId, tossMessage);
        return;
      }
      setState(failureState(tossMessage || CREDIT_RESULT_COPY.failureMessage));
    } catch (error) {
      handleError(error);
    }
  }, [fail, handleError, pollOrder, tossMessage]);

  const run = mode === "success" ? runSuccess : runFail;
  const runnable = mode === "success" ? success !== null : Boolean(fail?.abort);

  useEffect(() => {
    mountedRef.current = true;
    if (runnable && !startedRef.current) {
      startedRef.current = true;
      void run();
    }
    return () => {
      mountedRef.current = false;
    };
  }, [run, runnable]);

  const recheck = useCallback(() => {
    setState({ kind: "processing", exhausted: false });
    void run();
  }, [run]);

  return { state, returnTo, back: creditReturnBack(returnTo), orderId, recheck };
}
