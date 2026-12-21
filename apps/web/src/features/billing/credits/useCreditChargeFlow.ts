import { useCallback } from "react";
import { useSearchParams } from "react-router";
import type { AgeDeclaration, CreditCheckoutPreviewOpen } from "shared-types";
import { postCreditAgeDeclaration } from "../../../shared/api/billingCredits";
import { creditReturnBack, resolveCreditReturnTo } from "./creditChargeReturn";
import { useCreditPreviewContext } from "./creditPreviewContext";
import { deriveCreditChargeView, type CreditChargeView } from "./deriveCreditChargeView";
import { useCreditCheckoutPreview } from "./useCreditCheckoutPreview";

/**
 * `/billing/credits?returnTo=` 흐름 상태. 단계(`view`)는 서버 미리보기 판정을 따르는 순수 함수 `deriveCreditChargeView`가 정한다.
 * 미리보기는 `CreditsOpenGate`가 불러온 값을 쓰고(게이트 밖이면 직접 부른다), 연령 신고·조건 변경 뒤에는 다시 불러 서버 판정에 맞춘다.
 */
export function useCreditChargeFlow(): {
  view: CreditChargeView;
  preview: CreditCheckoutPreviewOpen | null;
  returnTo: string;
  back: { to: string; label: string };
  refresh: () => void;
  declareAge: (declaration: AgeDeclaration) => Promise<void>;
} {
  const shared = useCreditPreviewContext();
  const own = useCreditCheckoutPreview(shared === null);
  const { state, reload } = shared ?? own;
  const [searchParams] = useSearchParams();
  const returnTo = resolveCreditReturnTo(searchParams.get("returnTo"));

  const preview = state.kind === "ready" ? state.preview : null;
  const view = deriveCreditChargeView({ preview, failed: state.kind === "error" });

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

  return {
    view,
    preview: preview?.available ? preview : null,
    returnTo,
    back: creditReturnBack(returnTo),
    refresh,
    declareAge,
  };
}
