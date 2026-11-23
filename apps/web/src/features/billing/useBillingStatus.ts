import { useCallback, useEffect, useRef, useState } from "react";
import type { BillingStatusResponse } from "shared-types";
import { fetchBillingStatus } from "../../shared/api/billingStatus";

export type BillingNotice = NonNullable<BillingStatusResponse["notice"]>;

/**
 * 이용 안내 배너용 상태(L1_BILLING §4.1, Phase 1). 마운트 시 1회, 탭이 다시 보일 때(visibilitychange → visible)마다
 * 다시 조회한다 — 날짜가 바뀌거나 무료 운영이 끝난 뒤 돌아와도 문구가 맞게.
 *
 * 실패(네트워크·인증·서버 오류·배포 전 404)는 조용히 배너를 숨긴다(notice null). 권한 차단은 이 훅이 아니라 서버 402가 한다.
 */
export function useBillingStatus(): { notice: BillingNotice | null } {
  const [notice, setNotice] = useState<BillingNotice | null>(null);
  const requestIdRef = useRef(0);

  // 첫 문장이 `await`이라 effect에서 불러도 동기 setState가 없다(`react-hooks/set-state-in-effect`, useProblemHistoryList와 같은 방식).
  const load = useCallback(async (requestId: number) => {
    try {
      const status = await fetchBillingStatus();
      if (requestIdRef.current === requestId) setNotice(status.notice);
    } catch {
      if (requestIdRef.current === requestId) setNotice(null);
    }
  }, []);

  useEffect(() => {
    void load(++requestIdRef.current);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void load(++requestIdRef.current);
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      // 언마운트 뒤 늦게 온 응답이 setState하지 않게 한다.
      requestIdRef.current += 1;
    };
  }, [load]);

  return { notice };
}
