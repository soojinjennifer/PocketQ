import type { CheckoutResult } from "shared-types";
import { PaymentResultView } from "./PaymentResultView";

interface RetryResultModalProps {
  result: CheckoutResult | null;
  /** 실패 모달의 "결제 다시 시도" — 결과를 닫고 미리보기를 다시 불러온다. */
  onRetryAgain: () => void;
}

/** 재결제 결과 모달(Figma `490:384` 성공 / `490:411` 실패). 결과가 없으면 그리지 않는다. */
export function RetryResultModal({ result, onRetryAgain }: RetryResultModalProps) {
  if (!result) return null;
  if (result.outcome === "succeeded") {
    return (
      <PaymentResultView kind="success" nextBillingDate={result.subscription?.nextBillingDate} />
    );
  }
  return (
    <PaymentResultView
      kind="failure"
      title="결제가 완료되지 않았어요"
      message={result.failure?.message ?? "카드를 확인하고 다시 시도해 주세요."}
      actionLabel="결제 다시 시도"
      onAction={onRetryAgain}
    />
  );
}
