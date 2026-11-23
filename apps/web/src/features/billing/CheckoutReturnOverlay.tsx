import { useNavigate } from "react-router";
import { PaymentResultView } from "./PaymentResultView";
import type { CheckoutReturnState } from "./useCheckoutReturn";

interface CheckoutReturnOverlayProps {
  state: CheckoutReturnState;
  /** 연결 실패 시 같은 authKey로 다시 확인. */
  onReconfirm: () => void;
}

/** 카드 등록 복귀 화면의 결과 모달(성공 `490:384` / 실패 `490:411`). 처리 중이면 그리지 않는다. */
export function CheckoutReturnOverlay({ state, onReconfirm }: CheckoutReturnOverlayProps) {
  const navigate = useNavigate();
  if (state.kind === "success") {
    return (
      <PaymentResultView
        kind="success"
        nextBillingDate={state.result.subscription?.nextBillingDate}
      />
    );
  }
  if (state.kind === "failure") {
    const reconfirm = state.next === "reconfirm";
    return (
      <PaymentResultView
        kind="failure"
        title={state.title}
        message={state.message}
        actionLabel={reconfirm ? "다시 확인" : "결제 다시 시도"}
        onAction={
          reconfirm ? onReconfirm : () => void navigate("/billing/subscribe", { replace: true })
        }
      />
    );
  }
  return null;
}
