import { useCallback, useState } from "react";
import type { AgeDeclaration, CheckoutPreviewOpen, GuardianConsentRequest } from "shared-types";
import { postAgeDeclaration, requestGuardianConsent } from "../../shared/api/billingCheckout";
import { deriveSubscribeView, type SubscribeView } from "./deriveSubscribeView";
import { useCheckoutPreview } from "./useCheckoutPreview";
import { useRetryPayment } from "./useRetryPayment";

/**
 * `/billing/subscribe` 흐름 상태. 화면 단계(`view`)는 서버 미리보기 판정을 따르는 순수 함수 `deriveSubscribeView`가 정한다.
 * 연령 신고·보호자 요청 뒤에는 미리보기를 다시 불러 단계를 서버 판정에 맞춘다.
 */
export function useSubscribeFlow() {
  const { state, reload } = useCheckoutPreview();
  const [editingGuardian, setEditingGuardian] = useState(false);
  const [usingNewCard, setUsingNewCard] = useState(false);
  const [lastGuardianRequest, setLastGuardianRequest] = useState<GuardianConsentRequest | null>(
    null,
  );

  const preview = state.kind === "ready" ? state.preview : null;
  const openPreview: CheckoutPreviewOpen | null = preview?.available ? preview : null;
  const view: SubscribeView = deriveSubscribeView({
    preview,
    failed: state.kind === "error",
    editingGuardian,
    usingNewCard,
  });

  const refresh = useCallback(() => {
    void reload();
  }, [reload]);

  const retry = useRetryPayment(refresh);
  const editGuardian = useCallback(() => setEditingGuardian(true), []);
  const cancelEditGuardian = useCallback(() => setEditingGuardian(false), []);
  const chooseNewCard = useCallback(() => setUsingNewCard(true), []);
  const retryResult = retry.state.kind === "settled" ? retry.state.result : null;
  const { dismissResult } = retry;
  /** 재결제 실패 모달의 "결제 다시 시도" — 결과를 닫고 미리보기를 다시 불러온다. */
  const retryAgain = useCallback(() => {
    dismissResult();
    refresh();
  }, [dismissResult, refresh]);

  const declareAge = useCallback(
    async (declaration: AgeDeclaration) => {
      await postAgeDeclaration(declaration);
      await reload();
    },
    [reload],
  );

  const submitGuardian = useCallback(
    async (request: GuardianConsentRequest) => {
      await requestGuardianConsent(request);
      setLastGuardianRequest(request);
      setEditingGuardian(false);
      await reload();
    },
    [reload],
  );

  return {
    view,
    preview: openPreview,
    refresh,
    declareAge,
    submitGuardian,
    lastGuardianRequest,
    editGuardian,
    cancelEditGuardian,
    chooseNewCard,
    retry,
    retryResult,
    retryAgain,
  };
}
