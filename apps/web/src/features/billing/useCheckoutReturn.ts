import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import type { CheckoutResult } from "shared-types";
import { confirmCheckout } from "../../shared/api/billingCheckout";
import { isNetworkError } from "../../shared/api/NetworkError";
import { billingErrorMessage } from "./billingErrors";
import { pollWhileProcessing } from "./pollCheckoutResult";

export type CheckoutReturnMode = "success" | "fail";

export type CheckoutReturnState =
  | { kind: "processing"; exhausted: boolean }
  | { kind: "success"; result: CheckoutResult }
  | {
      kind: "failure";
      title: string;
      message: string;
      /** subscribe: 구독 신청 화면으로(재결제·카드 다시 등록), reconfirm: 같은 authKey로 다시 확인(연결 실패). */
      next: "subscribe" | "reconfirm";
    };

const PAYMENT_FAILED_TITLE = "결제가 완료되지 않았어요";
const AUTH_FAILED_TITLE = "카드 등록이 완료되지 않았어요";

function fromResult(result: CheckoutResult): CheckoutReturnState {
  switch (result.outcome) {
    case "succeeded":
      return { kind: "success", result };
    case "payment_failed":
      return {
        kind: "failure",
        title: PAYMENT_FAILED_TITLE,
        message: result.failure?.message ?? "카드를 확인하고 다시 시도해 주세요.",
        next: "subscribe",
      };
    case "auth_failed":
      return {
        kind: "failure",
        title: AUTH_FAILED_TITLE,
        message: result.failure?.message ?? "카드 등록을 다시 시도해 주세요.",
        next: "subscribe",
      };
    case "processing":
      return { kind: "processing", exhausted: true };
  }
}

/**
 * 토스 카드 등록창에서 돌아온 화면(`/billing/checkout/success|fail?checkoutId=…`).
 * - success: 쿼리의 checkoutId·authKey·customerKey로 `checkout/confirm`을 **한 번만** 보낸다(ref 가드 — StrictMode 이중 effect에도 1회).
 *   processing이면 같은 authKey로 3초 간격 최대 10회 다시 보낸다(서버는 재청구하지 않고 정리된 결과를 준다).
 *   authKey는 URL에서 지우지 않는다(새로고침 시 같은 값으로 재확인).
 * - fail: 토스가 붙인 `message`를 보여 주고 구독 신청으로 돌려보낸다.
 * 이 훅은 `ProtectedRoute` 안(로그인 확인 뒤)에서만 렌더된다 — 인증 준비 전 confirm을 보내지 않는다.
 */
export function useCheckoutReturn(mode: CheckoutReturnMode): {
  state: CheckoutReturnState;
  reconfirm: () => void;
} {
  const [searchParams] = useSearchParams();
  const checkoutId = searchParams.get("checkoutId");
  const authKey = searchParams.get("authKey");
  const customerKey = searchParams.get("customerKey");
  const failMessage = searchParams.get("message");

  const [state, setState] = useState<CheckoutReturnState>(() => {
    if (mode === "fail") {
      return {
        kind: "failure",
        title: AUTH_FAILED_TITLE,
        message: failMessage ?? "카드 등록이 취소됐거나 완료되지 않았어요.",
        next: "subscribe",
      };
    }
    if (!checkoutId || !authKey || !customerKey) {
      return {
        kind: "failure",
        title: AUTH_FAILED_TITLE,
        message: "결제 정보가 올바르지 않아요. 구독 신청을 처음부터 다시 진행해 주세요.",
        next: "subscribe",
      };
    }
    return { kind: "processing", exhausted: false };
  });

  const startedRef = useRef(false);
  const mountedRef = useRef(false);

  const run = useCallback(async () => {
    if (!checkoutId || !authKey || !customerKey) return;
    try {
      const outcome = await pollWhileProcessing(
        () => confirmCheckout({ checkoutId, authKey, customerKey }),
        {
          isCancelled: () => !mountedRef.current,
        },
      );
      if (outcome.kind === "cancelled") return;
      setState(fromResult(outcome.result));
    } catch (error) {
      if (!mountedRef.current) return;
      setState({
        kind: "failure",
        title: isNetworkError(error) ? "결제 결과를 확인하지 못했어요" : AUTH_FAILED_TITLE,
        message: billingErrorMessage(error, "결제 결과를 확인하지 못했어요."),
        next: isNetworkError(error) ? "reconfirm" : "subscribe",
      });
    }
  }, [authKey, checkoutId, customerKey]);

  useEffect(() => {
    mountedRef.current = true;
    if (mode === "success" && !startedRef.current && checkoutId && authKey && customerKey) {
      startedRef.current = true;
      void run();
    }
    return () => {
      mountedRef.current = false;
    };
  }, [mode, run, checkoutId, authKey, customerKey]);

  const reconfirm = useCallback(() => {
    setState({ kind: "processing", exhausted: false });
    void run();
  }, [run]);

  return { state, reconfirm };
}
