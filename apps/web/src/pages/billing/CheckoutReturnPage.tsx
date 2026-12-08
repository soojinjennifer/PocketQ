import { CheckoutReturnOverlay } from "../../features/billing/CheckoutReturnOverlay";
import { PaymentResultView } from "../../features/billing/PaymentResultView";
import {
  useCheckoutReturn,
  type CheckoutReturnMode,
} from "../../features/billing/useCheckoutReturn";
import { AppPageShell } from "../../shared/ui/page-shell/AppPageShell";
import { TitledPage } from "../../shared/ui/page-shell/TitledPage";

interface CheckoutReturnPageProps {
  mode: CheckoutReturnMode;
}

/**
 * `/billing/checkout/success|fail`(Figma `504:2654` 처리 중 팝업 / `490:384` 성공 / `490:411` 실패). 조립만 한다 —
 * confirm 1회·processing 재확인은 `useCheckoutReturn`.
 * 배경은 구독 결제 화면 틀(로고 + "‹ 설정", "구독 결제" > "구독 관리")만 — 미리보기는 다시 불러오지 않는다(토스 복귀 직후 confirm과
 * 경쟁해 화면이 흔들림). 처리 중(7A)·성공(7B)·실패(7C)는 모두 그 위 팝업이고, 배경은 항상 `inert`.
 */
export function CheckoutReturnPage({ mode }: CheckoutReturnPageProps) {
  const { state, reconfirm } = useCheckoutReturn(mode);

  return (
    <AppPageShell
      header="back"
      back={{ to: "/settings", label: "설정" }}
      align="top"
      inert
      overlay={
        state.kind === "processing" ? (
          <PaymentResultView kind="processing" exhausted={state.exhausted} />
        ) : (
          <CheckoutReturnOverlay state={state} onReconfirm={reconfirm} />
        )
      }
    >
      <TitledPage title="구독 결제" sectionTitle="구독 관리" width="checkout" />
    </AppPageShell>
  );
}
