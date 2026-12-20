import { useNavigate } from "react-router";
import { formatWon } from "../../../shared/lib/format/billingFormat";
import { Modal } from "../../../shared/ui/modal/Modal";
import { PaymentResultView } from "../PaymentResultView";
import { creditChargePath, creditReturnButtonLabel, forgetCreditReturn } from "./creditChargeReturn";
import { grantedCreditsLabel } from "./creditCheckoutRows";
import { CREDIT_RESULT_COPY, type CreditReturnState } from "./creditReturnResult";

interface CreditReturnOverlayProps {
  state: CreditReturnState;
  returnTo: string;
  orderId: string | null;
  /** 연결 실패 뒤 같은 요청을 다시(서버 멱등). */
  onRecheck: () => void;
}

/** 처리 중 팝업의 비활성 버튼 문구 — 누른 버튼 그대로. */
const PROCESSING_ACTION = "동의하고 결제하기";

/**
 * 12C 팝업(Figma 없음 — 7A/7B/7C 틀 임시, B-1). 처리 중 7A(`role="status"` 한 곳), 성공 7B(초점 = 주 버튼, returnTo로 replace 이동),
 * 실패 7C(alertdialog), 취소된 결제는 warning 모달(alertdialog). 금액·크레딧은 서버 값 그대로.
 */
export function CreditReturnOverlay({ state, returnTo, orderId, onRecheck }: CreditReturnOverlayProps) {
  const navigate = useNavigate();
  const leave = (to: string) => {
    forgetCreditReturn(orderId);
    void navigate(to, { replace: true });
  };

  if (state.kind === "processing") {
    return <PaymentResultView kind="processing" exhausted={state.exhausted} actionLabel={PROCESSING_ACTION} />;
  }
  if (state.kind === "success") {
    const granted = `${grantedCreditsLabel(state.order.credits, state.order.bonusCredits)}을 충전했어요.`;
    return (
      <PaymentResultView
        kind="success"
        title={CREDIT_RESULT_COPY.successTitle}
        description={state.balance ? `${granted} 지금 잔액은 ${formatWon(state.balance.balance)}크레딧이에요.` : granted}
        actionLabel={creditReturnButtonLabel(returnTo)}
        onAction={() => leave(returnTo)}
      />
    );
  }
  if (state.kind === "refunded") {
    return (
      <Modal
        icon="warning"
        title={CREDIT_RESULT_COPY.refundedTitle}
        description={CREDIT_RESULT_COPY.refundedMessage}
        actionLabel={CREDIT_RESULT_COPY.refundedAction}
        onAction={() => leave(returnTo)}
      />
    );
  }
  const reconfirm = state.next === "reconfirm";
  return (
    <PaymentResultView
      kind="failure"
      title={state.title}
      message={state.message}
      actionLabel={reconfirm ? CREDIT_RESULT_COPY.reconfirmAction : CREDIT_RESULT_COPY.retryAction}
      onAction={reconfirm ? onRecheck : () => leave(creditChargePath(returnTo))}
    />
  );
}
