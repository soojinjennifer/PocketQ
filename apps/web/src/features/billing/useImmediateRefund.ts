import { useCallback, useRef, useState } from "react";
import type { BillingRefundQuoteResponse, CancelImmediateResponse } from "shared-types";
import { cancelImmediately, changedRefundQuote, fetchRefundQuote } from "../../shared/api/billingManage";
import { billingErrorMessage } from "./billingErrors";

export type ImmediateRefundState =
  | { kind: "closed" }
  | { kind: "loading" }
  | { kind: "quote"; quote: BillingRefundQuoteResponse; submitting: boolean; error: string | null }
  | { kind: "loadError"; message: string }
  | { kind: "done"; result: CancelImmediateResponse };

/** 409 `quote_changed`로 새 견적을 다시 보여 줄 때의 안내(InlineAlert). */
export const QUOTE_CHANGED_MESSAGE = "환불 예정 금액이 바뀌었어요. 바뀐 금액을 확인한 뒤 다시 신청해 주세요.";

function newIdempotencyKey(): string {
  return `ir-${crypto.randomUUID()}`;
}

/**
 * 즉시 해지·환불 흐름(정책 2026-12 §2.1): 견적 조회 → 확인 → 신청 → 결과.
 * - 멱등 키는 확인 화면을 열 때 한 번 만든다. 연타·응답 유실 뒤 다시 누르기는 같은 키로 보낸다(서버가 환불을 한 번만 한다).
 * - ref 가드로 신청 중 두 번째 누름을 무시한다.
 * - 열 때·닫을 때마다 세대(`generationRef`)를 올린다. 닫은 뒤 늦게 온 견적·신청 응답은 버린다 — 닫힌 팝업이 다시 열리거나
 *   키가 지워진 견적 화면에서 신청이 아무 일도 안 하는 일을 막는다.
 * - 신청에는 사용자가 본 견적(금액·근거)을 함께 보낸다. 근거가 바뀌었거나 금액이 회차 10분어치를 넘게 줄면 서버가 409 `quote_changed`로
 *   답한다(해지하지 않았다) — 새 견적을 보여 주고 다시 확인받는다. 작은 차이는 서버가 접수 시각 금액으로 확정하고, 결과 화면은 그 확정 금액
 *   (`result.amount`)을 보여 준다.
 */
export function useImmediateRefund(onSettled: () => void) {
  const [state, setState] = useState<ImmediateRefundState>({ kind: "closed" });
  const keyRef = useRef<string | null>(null);
  const inFlightRef = useRef(false);
  const generationRef = useRef(0);

  const open = useCallback(() => {
    generationRef.current += 1;
    const generation = generationRef.current;
    keyRef.current = newIdempotencyKey();
    setState({ kind: "loading" });
    void (async () => {
      try {
        const quote = await fetchRefundQuote();
        if (generationRef.current !== generation) return;
        setState({ kind: "quote", quote, submitting: false, error: null });
      } catch (error) {
        if (generationRef.current !== generation) return;
        setState({ kind: "loadError", message: billingErrorMessage(error, "환불 예정 금액을 불러오지 못했어요.") });
      }
    })();
  }, []);

  const submit = useCallback(() => {
    if (inFlightRef.current || state.kind !== "quote") return;
    const key = keyRef.current;
    if (!key) return;
    inFlightRef.current = true;
    const generation = generationRef.current;
    const quote = state.quote;
    setState({ kind: "quote", quote, submitting: true, error: null });
    void (async () => {
      try {
        const result = await cancelImmediately(key, { amount: quote.amount, basis: quote.basis });
        if (generationRef.current !== generation) return;
        setState({ kind: "done", result });
      } catch (error) {
        if (generationRef.current !== generation) return;
        const fresh = changedRefundQuote(error);
        setState(
          fresh
            ? { kind: "quote", quote: fresh, submitting: false, error: QUOTE_CHANGED_MESSAGE }
            : { kind: "quote", quote, submitting: false, error: billingErrorMessage(error, "즉시 해지·환불을 완료하지 못했어요.") },
        );
      } finally {
        inFlightRef.current = false;
      }
    })();
  }, [state]);

  const close = useCallback(() => {
    const wasDone = state.kind === "done";
    generationRef.current += 1;
    keyRef.current = null;
    setState({ kind: "closed" });
    if (wasDone) onSettled();
  }, [onSettled, state.kind]);

  return { state, open, submit, close };
}
