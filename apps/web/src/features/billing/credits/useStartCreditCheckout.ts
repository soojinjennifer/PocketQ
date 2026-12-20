import { useCallback, useRef, useState } from "react";
import type { CreditCheckoutPack, CreditCheckoutPreviewOpen } from "shared-types";
import { ApiError } from "../../../shared/api/ApiError";
import { abortCreditCheckout, startCreditCheckout } from "../../../shared/api/billingCredits";
import { billingErrorMessage } from "../billingErrors";
import { openTossPayment } from "../openTossPayment";
import { rememberCreditReturn } from "./creditChargeReturn";

export type StartCreditCheckoutStatus = "idle" | "starting";

/** 임시 문구(결정 필요 D-W5·SDK 실패). */
export const CREDIT_START_COPY = {
  conditionsChanged: "동의를 해제했어요. 바뀐 내용을 확인하고 다시 동의해 주세요.",
  amountMismatch: "충전 금액이 바뀌었어요. 바뀐 내용을 확인하고 다시 동의해 주세요.",
  paymentNotOpened: "결제가 진행되지 않았어요. 다시 시도하면 새로 결제할 수 있어요.",
  startFailed: "충전을 시작하지 못했어요.",
} as const;

/** 서버 판정이 바뀌어 미리보기를 다시 불러와야 하는 start 오류(화면 단계가 달라진다). */
function isCreditStepChangingError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if (error.code === "conflict") return error.details?.["reason"] === "credit_payment_in_progress";
  return (
    error.code === "age_declaration_required" ||
    error.code === "guardian_consent_required" ||
    error.code === "credit_pack_not_found" ||
    error.code === "credits_disabled"
  );
}

interface StartCreditCheckoutOptions {
  /** 서버 판정이 바뀌었다 — 미리보기를 다시 불러온다. */
  onStepChanged: () => void;
  /** 화면에 보여 준 조건이 지금 값과 다르다 — 미리보기를 다시 불러오고 동의를 푼다(충전권 선택은 유지, D-W5). */
  onConditionsChanged: () => void;
}

/**
 * "동의하고 결제하기" — `credits/checkout/start` → 토스 SDK v2 `requestPayment`(결제창, 성공 시 successUrl로 이동).
 * - 누르는 즉시 비활성 + ref 가드로 한 번만 보낸다.
 * - start 응답 금액이 화면 금액과 다르면 결제창을 열지 않고 주문을 닫은 뒤 미리보기를 다시 불러온다.
 * - 결제창을 열기 직전 returnTo를 남긴다(`creditChargeReturn`).
 * - SDK 실패·창 닫힘(reject)은 주문을 한 번 닫고(abort, 실패해도 무시 — tick이 30분 뒤 정리) idle — 다시 누르면 새 주문이다.
 */
export function useStartCreditCheckout({ onStepChanged, onConditionsChanged }: StartCreditCheckoutOptions): {
  status: StartCreditCheckoutStatus;
  error: string | null;
  start: (input: { preview: CreditCheckoutPreviewOpen; pack: CreditCheckoutPack; returnTo: string }) => Promise<void>;
} {
  const [status, setStatus] = useState<StartCreditCheckoutStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const inFlightRef = useRef(false);

  const start = useCallback(
    async ({ preview, pack, returnTo }: { preview: CreditCheckoutPreviewOpen; pack: CreditCheckoutPack; returnTo: string }) => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      setStatus("starting");
      setError(null);
      try {
        const session = await startCreditCheckout({
          packId: pack.id,
          agreeConditions: true,
          agreeTermsRefund: true,
          shownAmount: pack.amount,
          shownCredits: pack.totalCredits,
          shownCreditsPerProblem: preview.creditsPerProblem,
          shownTermsVersion: preview.termsVersion,
          shownPricingVersion: preview.pricingVersion,
        });
        if (session.amount !== pack.amount) {
          void abortCreditCheckout({ creditOrderId: session.orderId }).catch(() => undefined);
          setError(CREDIT_START_COPY.amountMismatch);
          onConditionsChanged();
          return;
        }
        rememberCreditReturn(session.orderId, returnTo);
        try {
          // 결제창으로 이동하면 이 페이지를 떠난다.
          await openTossPayment(session);
        } catch {
          void abortCreditCheckout({ creditOrderId: session.orderId }).catch(() => undefined);
          setError(CREDIT_START_COPY.paymentNotOpened);
        }
      } catch (startError) {
        if (startError instanceof ApiError && startError.code === "credit_conditions_changed") {
          setError(`${billingErrorMessage(startError, CREDIT_START_COPY.startFailed)} ${CREDIT_START_COPY.conditionsChanged}`);
          onConditionsChanged();
        } else {
          setError(billingErrorMessage(startError, CREDIT_START_COPY.startFailed));
          if (isCreditStepChangingError(startError)) onStepChanged();
        }
      } finally {
        inFlightRef.current = false;
        setStatus("idle");
      }
    },
    [onConditionsChanged, onStepChanged],
  );

  return { status, error, start };
}
