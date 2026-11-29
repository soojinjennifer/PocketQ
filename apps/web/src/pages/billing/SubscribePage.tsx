import { AgeDeclarationStep } from "../../features/billing/AgeDeclarationStep";
import { CheckoutStep } from "../../features/billing/CheckoutStep";
import { isCenteredSubscribeView } from "../../features/billing/deriveSubscribeView";
import { GuardianRequestForm } from "../../features/billing/GuardianRequestForm";
import { GuardianWaitingCard } from "../../features/billing/GuardianWaitingCard";
import { RetryResultModal } from "../../features/billing/RetryResultModal";
import { RetryPaymentCard } from "../../features/billing/RetryPaymentCard";
import { SubscribeStatusNotice } from "../../features/billing/SubscribeStatusNotice";
import { useSubscribeFlow } from "../../features/billing/useSubscribeFlow";
import { LoadingMark } from "../../shared/ui/loading-mark/LoadingMark";
import { AppPageShell } from "../../shared/ui/page-shell/AppPageShell";

/**
 * `/billing/subscribe`(Figma `517:1209` 연령 / `504:968`·`504:1562` 신청 / `507:3062` 보호자 입력 / `489:328` 대기 / `491:553` 다른 결제사).
 * 조립만 한다 — `useSubscribeFlow().view`(서버 미리보기 판정)로 features/billing 컴포넌트를 고른다.
 */
export function SubscribePage() {
  const flow = useSubscribeFlow();
  const { view, preview } = flow;

  return (
    <AppPageShell
      align={isCenteredSubscribeView(view) ? "center" : "top"}
      inert={flow.retryResult !== null}
      overlay={<RetryResultModal result={flow.retryResult} onRetryAgain={flow.retryAgain} />}
    >
      {view === "loading" ? <LoadingMark label="구독 정보를 불러오는 중" /> : null}
      {view === "error" ||
      view === "unavailable" ||
      view === "otherProvider" ||
      view === "alreadySubscribed" ? (
        <SubscribeStatusNotice kind={view} onRetry={flow.refresh} otherProvider={preview?.otherProvider ?? null} />
      ) : null}
      {view === "age" ? <AgeDeclarationStep onSubmit={flow.declareAge} /> : null}
      {view === "guardianForm" ? (
        <GuardianRequestForm
          onSubmit={flow.submitGuardian}
          onCancel={preview?.blocker === "guardian_pending" ? flow.cancelEditGuardian : undefined}
        />
      ) : null}
      {view === "guardianWaiting" ? (
        <GuardianWaitingCard
          lastRequest={flow.lastGuardianRequest}
          onResend={flow.submitGuardian}
          onEdit={flow.editGuardian}
          onSettled={flow.refresh}
        />
      ) : null}
      {view === "checkout" && preview ? (
        <CheckoutStep preview={preview} onStepChanged={flow.refresh} />
      ) : null}
      {view === "retry" && preview ? (
        <RetryPaymentCard preview={preview} retry={flow.retry} onUseNewCard={flow.chooseNewCard} />
      ) : null}
    </AppPageShell>
  );
}
