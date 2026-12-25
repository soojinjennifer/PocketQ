import { useCallback, useEffect, useRef, useState } from "react";
import type { GuardianConsentCurrentResponse } from "shared-types";
import { fetchGuardianConsentCurrent } from "../../shared/api/billingCheckout";

export const GUARDIAN_POLL_INTERVAL_MS = 30_000;

/**
 * 보호자 동의 대기 상태(기본은 구독 `GET /api/billing/guardian-consents/current`, 충전은 `fetchCurrent`로 바꾼다 — 렌더마다 같은 함수여야 한다). 마운트 시·30초마다·탭이 다시 보일 때 조회하고,
 * pending이 아니게 되면(승인·거절·만료) `onSettled`로 알린다 — 화면은 미리보기를 다시 불러 단계를 바꾼다.
 */
export function useGuardianWaiting(
  onSettled: () => void,
  fetchCurrent: () => Promise<GuardianConsentCurrentResponse> = fetchGuardianConsentCurrent,
): {
  current: GuardianConsentCurrentResponse | null;
  refresh: () => Promise<void>;
} {
  const [current, setCurrent] = useState<GuardianConsentCurrentResponse | null>(null);
  const requestIdRef = useRef(0);
  const onSettledRef = useRef(onSettled);
  useEffect(() => {
    onSettledRef.current = onSettled;
  }, [onSettled]);

  const load = useCallback(async (requestId: number) => {
    try {
      const next = await fetchCurrent();
      if (requestIdRef.current !== requestId) return;
      setCurrent(next);
      if (next.status !== "pending") onSettledRef.current();
    } catch {
      // 조회 실패는 조용히 넘기고 다음 주기에 다시 본다(대기 화면은 그대로).
    }
  }, [fetchCurrent]);

  useEffect(() => {
    void load(++requestIdRef.current);
    const timer = window.setInterval(
      () => void load(++requestIdRef.current),
      GUARDIAN_POLL_INTERVAL_MS,
    );
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void load(++requestIdRef.current);
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      requestIdRef.current += 1;
    };
  }, [load]);

  const refresh = useCallback(() => load(++requestIdRef.current), [load]);
  return { current, refresh };
}

/** `resendAvailableAt`까지 false, 지나면 true. 남은 시간은 보여 주지 않는다(D-10, 카운트다운 알림 금지). */
export function useResendReady(resendAvailableAt: string | null | undefined): boolean {
  const target = resendAvailableAt ? Date.parse(resendAvailableAt) : Number.NaN;
  const [readyFor, setReadyFor] = useState<number | null>(null);

  useEffect(() => {
    if (Number.isNaN(target)) return;
    // 이미 지났으면 0ms 뒤(다음 틱)에 켠다 — 렌더 중 현재 시각을 읽지 않는다.
    const timer = window.setTimeout(() => setReadyFor(target), Math.max(0, target - Date.now()));
    return () => window.clearTimeout(timer);
  }, [target]);

  return Number.isNaN(target) || readyFor === target;
}
