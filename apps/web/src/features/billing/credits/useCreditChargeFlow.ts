import { useCallback, useState } from "react";
import { useSearchParams } from "react-router";
import type { AgeDeclaration, CreditCheckoutPreviewOpen, GuardianConsentRequest } from "shared-types";
import { postCreditAgeDeclaration, requestCreditGuardianConsent } from "../../../shared/api/billingCredits";
import { creditReturnBack, resolveCreditReturnTo } from "./creditChargeReturn";
import { useCreditPreviewContext } from "./creditPreviewContext";
import { deriveCreditChargeView, type CreditChargeView } from "./deriveCreditChargeView";
import { useCreditCheckoutPreview } from "./useCreditCheckoutPreview";

/** 서버 판정 위에 얹는 화면 단계. packs = 대기 중이어도 충전권 선택으로 돌아왔다(다른 충전권을 고를 수 있게). */
type GuardianStep = { kind: "auto" } | { kind: "packs" } | { kind: "form"; packId: string };

const AUTO: GuardianStep = { kind: "auto" };

/**
 * `/billing/credits?returnTo=` 흐름 상태. 단계(`view`)는 서버 미리보기 판정을 따르는 순수 함수 `deriveCreditChargeView`가 정한다.
 * 미리보기는 `CreditsOpenGate`가 불러온 값을 쓰고(게이트 밖이면 직접 부른다), 연령 신고·조건 변경 뒤에는 다시 불러 서버 판정에 맞춘다.
 * 만 19세 미만(레인 ④): 충전권 선택 → 보호자 정보 입력 → 대기(30초마다 확인) → 동의가 오면 그 충전권으로 결제.
 */
export function useCreditChargeFlow(): {
  view: CreditChargeView;
  preview: CreditCheckoutPreviewOpen | null;
  returnTo: string;
  back: { to: string; label: string };
  refresh: () => void;
  declareAge: (declaration: AgeDeclaration) => Promise<void>;
  /** 이번 화면에서 보낸 보호자 정보(다시 보내기용, 새로고침하면 없다). */
  lastGuardianRequest: GuardianConsentRequest | null;
  openGuardianForm: (packId: string) => void;
  editGuardian: () => void;
  backToPacks: () => void;
  submitGuardian: (request: GuardianConsentRequest) => Promise<void>;
  settleGuardian: () => void;
} {
  const shared = useCreditPreviewContext();
  const own = useCreditCheckoutPreview(shared === null);
  const { state, reload } = shared ?? own;
  const [searchParams] = useSearchParams();
  const returnTo = resolveCreditReturnTo(searchParams.get("returnTo"));

  const preview = state.kind === "ready" ? state.preview : null;
  const [step, setStep] = useState<GuardianStep>(AUTO);
  const [lastRequest, setLastRequest] = useState<{ packId: string; request: GuardianConsentRequest } | null>(null);
  const serverView = deriveCreditChargeView({ preview, failed: state.kind === "error" });
  const guardianStage = serverView === "checkout" || serverView === "guardianWaiting";
  const view: CreditChargeView = !guardianStage || step.kind === "auto" ? serverView : step.kind === "form" ? "guardianForm" : "checkout";
  const pendingPackId = preview?.available ? (preview.guardian?.packId ?? null) : null;

  const refresh = useCallback(() => {
    void reload();
  }, [reload]);

  const declareAge = useCallback(
    async (declaration: AgeDeclaration) => {
      await postCreditAgeDeclaration(declaration);
      await reload();
    },
    [reload],
  );

  const openGuardianForm = useCallback((packId: string) => setStep({ kind: "form", packId }), []);
  const backToPacks = useCallback(() => setStep({ kind: "packs" }), []);
  const editGuardian = useCallback(() => {
    setStep(pendingPackId ? { kind: "form", packId: pendingPackId } : { kind: "packs" });
  }, [pendingPackId]);
  const settleGuardian = useCallback(() => {
    setStep(AUTO);
    void reload();
  }, [reload]);

  const requestPackId = step.kind === "form" ? step.packId : pendingPackId;
  const submitGuardian = useCallback(
    async (request: GuardianConsentRequest) => {
      if (!requestPackId) return;
      await requestCreditGuardianConsent({ packId: requestPackId, ...request });
      setLastRequest({ packId: requestPackId, request });
      await reload();
      setStep(AUTO);
    },
    [reload, requestPackId],
  );

  return {
    view,
    preview: preview?.available ? preview : null,
    returnTo,
    back: creditReturnBack(returnTo),
    refresh,
    declareAge,
    lastGuardianRequest: lastRequest !== null && lastRequest.packId === pendingPackId ? lastRequest.request : null,
    openGuardianForm,
    editGuardian,
    backToPacks,
    submitGuardian,
    settleGuardian,
  };
}
