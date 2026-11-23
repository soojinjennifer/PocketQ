import { useEffect, useRef, useState } from "react";
import type { GuardianConsentCurrentResponse } from "shared-types";
import { fetchGuardianConsentCurrent } from "../../shared/api/billingCheckout";

/** 설정 화면 보호자 동의 상태(만 19세 미만 신고자만, `enabled`). 실패하면 null — 섹션은 상태 없이 그린다. */
export function useGuardianCurrent(enabled: boolean): GuardianConsentCurrentResponse | null {
  const [current, setCurrent] = useState<GuardianConsentCurrentResponse | null>(null);
  const requestIdRef = useRef(0);

  useEffect(() => {
    if (!enabled) return;
    const requestId = ++requestIdRef.current;
    const load = async () => {
      try {
        const next = await fetchGuardianConsentCurrent();
        if (requestIdRef.current === requestId) setCurrent(next);
      } catch {
        if (requestIdRef.current === requestId) setCurrent(null);
      }
    };
    void load();
    return () => {
      requestIdRef.current += 1;
    };
  }, [enabled]);

  return enabled ? current : null;
}
