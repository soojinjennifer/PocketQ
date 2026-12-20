import { useCallback, useEffect, useRef, useState } from "react";
import type { CreditCheckoutPreviewResponse } from "shared-types";
import { fetchCreditCheckoutPreview } from "../../../shared/api/billingCredits";

export type CreditPreviewState =
  | { kind: "loading" }
  | { kind: "ready"; preview: CreditCheckoutPreviewResponse }
  | { kind: "error"; message: string };

export interface CreditPreviewHandle {
  state: CreditPreviewState;
  reload: () => Promise<void>;
}

/**
 * `GET /api/billing/credits/checkout-preview` 상태(`useCheckoutPreview`와 같은 규칙). `enabled`가 false면 부르지 않는다.
 * `reload`는 이전 화면을 유지한 채 다시 불러온다(조건 변경·연령 신고 뒤 — 폼이 다시 마운트되지 않게).
 */
export function useCreditCheckoutPreview(enabled = true): CreditPreviewHandle {
  const [state, setState] = useState<CreditPreviewState>({ kind: "loading" });
  const requestIdRef = useRef(0);

  const load = useCallback(async (requestId: number) => {
    try {
      const preview = await fetchCreditCheckoutPreview();
      if (requestIdRef.current === requestId) setState({ kind: "ready", preview });
    } catch (error) {
      if (requestIdRef.current === requestId) {
        setState({
          kind: "error",
          message: error instanceof Error ? error.message : "충전 정보를 불러오지 못했어요.",
        });
      }
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void load(++requestIdRef.current);
    return () => {
      requestIdRef.current += 1;
    };
  }, [enabled, load]);

  const reload = useCallback(() => load(++requestIdRef.current), [load]);

  return { state, reload };
}
