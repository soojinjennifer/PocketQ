import { CheckoutReturnOverlay } from "../../features/billing/CheckoutReturnOverlay";
import { PaymentResultView } from "../../features/billing/PaymentResultView";
import {
  useCheckoutReturn,
  type CheckoutReturnMode,
} from "../../features/billing/useCheckoutReturn";
import { AppPageShell } from "../../shared/ui/page-shell/AppPageShell";

interface CheckoutReturnPageProps {
  mode: CheckoutReturnMode;
}

/**
 * `/billing/checkout/success|fail`(Figma `504:2654`(유력, 2026-11-29 재매핑) 처리 중 / `490:384` 성공 / `490:411` 실패). 조립만 한다 —
 * confirm 1회·processing 재확인은 `useCheckoutReturn`.
 */
export function CheckoutReturnPage({ mode }: CheckoutReturnPageProps) {
  const { state, reconfirm } = useCheckoutReturn(mode);

  return (
    <AppPageShell
      align="center"
      inert={state.kind !== "processing"}
      overlay={<CheckoutReturnOverlay state={state} onReconfirm={reconfirm} />}
    >
      {state.kind === "processing" ? (
        <PaymentResultView kind="processing" exhausted={state.exhausted} />
      ) : null}
    </AppPageShell>
  );
}
