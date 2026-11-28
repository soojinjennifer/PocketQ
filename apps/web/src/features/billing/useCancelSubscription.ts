import { useCallback, useRef, useState } from "react";
import type { CancelSubscriptionResponse, UndoCancelResponse } from "shared-types";
import { cancelSubscription, undoCancelSubscription } from "../../shared/api/billingManage";
import { billingErrorMessage } from "./billingErrors";

type MutationResult<T> =
  | { ok: true; data: T }
  /** error가 없으면 이미 진행 중이라 무시된 호출. */
  | { ok: false; error?: unknown };

/** 해지·해지 취소 공통 — 요청 중 `busy` + ref 가드(연타·모달 버튼 두 번 눌림에도 1회), 실패는 서버 문구. */
function useGuardedMutation<T>(call: () => Promise<T>, fallback: string) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlightRef = useRef(false);

  const run = useCallback(async (): Promise<MutationResult<T>> => {
    if (inFlightRef.current) return { ok: false };
    inFlightRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const data = await call();
      return { ok: true, data };
    } catch (mutationError) {
      setError(billingErrorMessage(mutationError, fallback));
      return { ok: false, error: mutationError };
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  }, [call, fallback]);

  const clearError = useCallback(() => setError(null), []);

  return { busy, error, run, clearError };
}

/** `POST /api/billing/cancel`(8C "해지 예약하기"). */
export function useCancelSubscription() {
  return useGuardedMutation<CancelSubscriptionResponse>(cancelSubscription, "구독을 해지하지 못했어요.");
}

/**
 * `POST /api/billing/cancel/undo`(8B "구독 계속하기"). 403 `guardian_consent_required`·409 `period_ended` 등은 서버 문구를
 * 그대로 InlineAlert로 보여 준다(DN-12).
 */
export function useUndoCancel() {
  return useGuardedMutation<UndoCancelResponse>(undoCancelSubscription, "구독을 계속하지 못했어요.");
}
