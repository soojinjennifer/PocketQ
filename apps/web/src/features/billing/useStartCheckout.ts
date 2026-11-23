import { useCallback, useRef, useState } from "react";
import type { CheckoutStartResponse } from "shared-types";
import { startCheckout } from "../../shared/api/billingCheckout";
import { billingErrorMessage, isStepChangingError } from "./billingErrors";
import { loadTossPayments } from "./tossSdk";

export type StartCheckoutStatus = "idle" | "starting" | "sdkFailed";

/**
 * "동의하고 카드 등록·결제하기" — `checkout/start` → 토스 SDK v2 동적 로드 → `requestBillingAuth`(카드 등록창, 성공 시 successUrl로 이동).
 * 누르는 즉시 비활성 + ref 가드로 중복 호출을 막는다. SDK를 열지 못하면 start 응답을 보관해 "카드 등록창 열기"로 SDK만 다시 연다.
 * 서버 판정이 바뀐 오류(연령·보호자·이미 구독 등)는 `onStepChanged`로 미리보기를 다시 불러 단계를 바꾼다.
 */
export function useStartCheckout(onStepChanged: () => void): {
  status: StartCheckoutStatus;
  error: string | null;
  start: (shownNextBillingDate: string) => Promise<void>;
  reopen: () => Promise<void>;
} {
  const [status, setStatus] = useState<StartCheckoutStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const sessionRef = useRef<CheckoutStartResponse | null>(null);

  const openSdk = useCallback(async (session: CheckoutStartResponse) => {
    try {
      const toss = await loadTossPayments(session.clientKey);
      // 결제창으로 이동하면 이 페이지를 떠난다. 사용자가 창을 닫으면(USER_CANCEL 등) reject → 다시 누를 수 있게 idle.
      await toss.payment({ customerKey: session.customerKey }).requestBillingAuth({
        method: "CARD",
        successUrl: session.successUrl,
        failUrl: session.failUrl,
      });
      setStatus("idle");
    } catch {
      setStatus("sdkFailed");
      setError("카드 등록창을 열지 못했어요. 아래 버튼으로 다시 열어 주세요.");
    }
  }, []);

  const start = useCallback(
    async (shownNextBillingDate: string) => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      setStatus("starting");
      setError(null);
      try {
        const session = await startCheckout({
          planId: "basic_monthly",
          agreeRecurring: true,
          agreeTermsRefund: true,
          shownNextBillingDate,
        });
        sessionRef.current = session;
        await openSdk(session);
      } catch (startError) {
        setStatus("idle");
        setError(billingErrorMessage(startError, "구독 신청을 시작하지 못했어요."));
        if (isStepChangingError(startError)) onStepChanged();
      } finally {
        inFlightRef.current = false;
      }
    },
    [onStepChanged, openSdk],
  );

  const reopen = useCallback(async () => {
    const session = sessionRef.current;
    if (!session || inFlightRef.current) return;
    inFlightRef.current = true;
    setStatus("starting");
    setError(null);
    try {
      await openSdk(session);
    } finally {
      inFlightRef.current = false;
    }
  }, [openSdk]);

  return { status, error, start, reopen };
}
