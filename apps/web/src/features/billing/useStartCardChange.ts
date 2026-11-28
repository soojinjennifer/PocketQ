import { useCallback, useRef, useState } from "react";
import { startCardChange } from "../../shared/api/billingManage";
import { billingErrorMessage } from "./billingErrors";
import { openTossBillingAuth } from "./openTossBillingAuth";

/**
 * 결제 카드 변경 시작(BILL-8A "카드 변경"·설정 "결제 카드 변경", DN-4) — `card/change/start` → 토스 카드 등록창.
 * 성공하면 토스가 `/billing/card/success|fail?changeId=…`로 돌려보낸다(결과는 8E/8F 모달).
 * 누르는 즉시 `starting` + ref 가드로 중복 호출을 막는다. 시작 단계 오류(409 conflict·403 billing_unavailable 등)와 창 열기 실패는
 * 8F가 아니라 `error`(InlineAlert)로 보여 준다(디자인 §3.5).
 */
export function useStartCardChange(): {
  starting: boolean;
  error: string | null;
  /** 토스 창을 열었으면 true, 시작·창 열기에 실패했으면(또는 이미 진행 중이면) false. */
  start: () => Promise<boolean>;
} {
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlightRef = useRef(false);

  const start = useCallback(async (): Promise<boolean> => {
    if (inFlightRef.current) return false;
    inFlightRef.current = true;
    setStarting(true);
    setError(null);
    try {
      const session = await startCardChange();
      try {
        await openTossBillingAuth(session);
        return true;
      } catch {
        setError("카드 등록창을 열지 못했어요. 다시 시도해 주세요.");
        return false;
      }
    } catch (startError) {
      setError(billingErrorMessage(startError, "카드 변경을 시작하지 못했어요."));
      return false;
    } finally {
      inFlightRef.current = false;
      setStarting(false);
    }
  }, []);

  return { starting, error, start };
}
