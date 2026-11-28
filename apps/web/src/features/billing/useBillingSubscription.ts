import { useCallback, useEffect, useRef, useState } from "react";
import type { BillingSubscriptionResponse } from "shared-types";
import { fetchBillingSubscription } from "../../shared/api/billingManage";
import { billingErrorMessage } from "./billingErrors";

export type BillingSubscriptionState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; data: BillingSubscriptionResponse };

/**
 * `GET /api/billing/subscription`(구독 관리 8A/8B/8D·설정 10C/10D). 마운트 시 1회 조회, `reload`는 해지·해지 취소·재결제 뒤 다시 그릴 때 쓴다.
 * 다시 조회하는 동안에는 이전 값을 그대로 보여 준다(버튼이 사라졌다 생기며 초점을 잃지 않게). 첫 조회 실패만 오류 상태가 된다.
 */
export function useBillingSubscription(): {
  state: BillingSubscriptionState;
  reload: () => Promise<void>;
} {
  const [state, setState] = useState<BillingSubscriptionState>({ kind: "loading" });
  const requestIdRef = useRef(0);

  // 첫 문장이 `await`이라 effect에서 불러도 동기 setState가 없다(`useBillingStatus`와 같은 방식).
  const load = useCallback(async (requestId: number) => {
    try {
      const data = await fetchBillingSubscription();
      if (requestIdRef.current === requestId) setState({ kind: "ready", data });
    } catch (error) {
      if (requestIdRef.current !== requestId) return;
      const message = billingErrorMessage(error, "구독 정보를 불러오지 못했어요.");
      setState((previous) => (previous.kind === "ready" ? previous : { kind: "error", message }));
    }
  }, []);

  useEffect(() => {
    void load(++requestIdRef.current);
    return () => {
      // 언마운트 뒤 늦게 온 응답이 setState하지 않게 한다.
      requestIdRef.current += 1;
    };
  }, [load]);

  // 이벤트 핸들러에서만 부른다. 오류 화면의 "다시 시도"면 로딩으로 바꿔 다시 조회한다.
  const reload = useCallback(() => {
    setState((previous) => (previous.kind === "error" ? { kind: "loading" } : previous));
    return load(++requestIdRef.current);
  }, [load]);

  return { state, reload };
}
