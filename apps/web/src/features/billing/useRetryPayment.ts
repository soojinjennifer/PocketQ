import { useCallback, useEffect, useRef, useState } from "react";
import type { CheckoutResult, CheckoutRetryRequest } from "shared-types";
import { ApiError } from "../../shared/api/ApiError";
import { retryCheckout } from "../../shared/api/billingCheckout";
import { billingErrorMessage, isStepChangingError } from "./billingErrors";
import { pollWhileProcessing } from "./pollCheckoutResult";

export type RetryPaymentState =
  { kind: "idle" } | { kind: "processing" } | { kind: "settled"; result: CheckoutResult };

/**
 * 첫 결제 실패(incomplete) 구독의 재결제(`POST /api/billing/retry`, L1 §4.3). 동의는 24시간 안이면 `{}`(Q-O7),
 * 미리보기 `retry.consentRequired`이거나 서버가 400 `consentRequired`를 주면(이 훅의 `consentRequired`) 동의 두 개를 받아 다시 보낸다. processing이면 같은 요청을 3초 간격 최대 10회.
 * 결제 Phase 3: past_due 재결제(구독 관리 화면)도 같은 훅을 쓴다 — `onSettled`를 주면 결과가 정해질 때 함께 부른다(선택, 기존 사용처 불변).
 */
export function useRetryPayment(onStepChanged: () => void, onSettled?: (result: CheckoutResult) => void) {
  const [state, setState] = useState<RetryPaymentState>({ kind: "idle" });
  const [consentRequired, setConsentRequired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const retry = useCallback(
    async (agreed: boolean) => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      setError(null);
      setState({ kind: "processing" });
      const body: CheckoutRetryRequest = agreed
        ? { agreeRecurring: true, agreeTermsRefund: true }
        : {};
      try {
        const outcome = await pollWhileProcessing(() => retryCheckout(body), {
          isCancelled: () => !mountedRef.current,
        });
        if (outcome.kind === "cancelled") return;
        if (outcome.kind === "exhausted") {
          setState({ kind: "idle" });
          setError(
            "결제 확인이 늦어지고 있어요. 잠시 후 다시 확인해 주세요. 결제는 한 번만 진행돼요.",
          );
          return;
        }
        setState({ kind: "settled", result: outcome.result });
        onSettled?.(outcome.result);
      } catch (retryError) {
        if (!mountedRef.current) return;
        setState({ kind: "idle" });
        if (retryError instanceof ApiError && retryError.details?.["consentRequired"] === true)
          setConsentRequired(true);
        setError(billingErrorMessage(retryError, "결제를 다시 시도하지 못했어요."));
        if (isStepChangingError(retryError)) onStepChanged();
      } finally {
        inFlightRef.current = false;
      }
    },
    [onStepChanged, onSettled],
  );

  const dismissResult = useCallback(() => setState({ kind: "idle" }), []);

  return { state, consentRequired, error, retry, dismissResult };
}
