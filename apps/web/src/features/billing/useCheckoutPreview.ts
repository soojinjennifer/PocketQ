import { useCallback, useEffect, useRef, useState } from "react";
import type { CheckoutPreviewResponse } from "shared-types";
import { fetchCheckoutPreview } from "../../shared/api/billingCheckout";

export type CheckoutPreviewState =
  | { kind: "loading" }
  | { kind: "ready"; preview: CheckoutPreviewResponse }
  | { kind: "error"; message: string };

/**
 * `GET /api/billing/checkout-preview` 상태. `enabled`가 false면 부르지 않는다(결제 닫힘이면 CTA·설정에서 조회하지 않음).
 * `reload`는 연령 신고·보호자 요청·보호자 승인 확인 뒤 다시 불러 화면 단계를 서버 판정(blocker)에 맞춘다.
 */
export function useCheckoutPreview(enabled = true): {
  state: CheckoutPreviewState;
  reload: () => Promise<void>;
} {
  const [state, setState] = useState<CheckoutPreviewState>({ kind: "loading" });
  const requestIdRef = useRef(0);

  const load = useCallback(async (requestId: number) => {
    try {
      const preview = await fetchCheckoutPreview();
      if (requestIdRef.current === requestId) setState({ kind: "ready", preview });
    } catch (error) {
      if (requestIdRef.current === requestId) {
        setState({
          kind: "error",
          message: error instanceof Error ? error.message : "구독 정보를 불러오지 못했어요.",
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
