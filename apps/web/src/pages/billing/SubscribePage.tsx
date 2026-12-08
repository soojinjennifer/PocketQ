import { AgeDeclarationStep } from "../../features/billing/AgeDeclarationStep";
import { CheckoutStep } from "../../features/billing/CheckoutStep";
import { isCenteredSubscribeView } from "../../features/billing/deriveSubscribeView";
import { GuardianRequestForm } from "../../features/billing/GuardianRequestForm";
import { GuardianWaitingCard } from "../../features/billing/GuardianWaitingCard";
import { RetryResultModal } from "../../features/billing/RetryResultModal";
import { RetryPaymentCard } from "../../features/billing/RetryPaymentCard";
import { SubscribePlanCard } from "../../features/billing/SubscribePlanCard";
import { SubscribeStatusNotice } from "../../features/billing/SubscribeStatusNotice";
import { useSubscribeFlow } from "../../features/billing/useSubscribeFlow";
import { LoadingMark } from "../../shared/ui/loading-mark/LoadingMark";
import { AppPageShell } from "../../shared/ui/page-shell/AppPageShell";
import {
  CHECKOUT_PAGE_CONTENT,
  PAGE_STACK,
  PLAN_CHECKOUT_COLUMNS,
  TITLE3,
} from "../../shared/ui/page-shell/layoutStyles";
import { ScreenTitle } from "../../shared/ui/screen-title/ScreenTitle";

/**
 * `/billing/subscribe`(Figma `517:1209` 연령 / `504:968`·`504:1562` 신청 / `507:3062` 보호자 입력 / `489:328` 대기 / `491:553` 다른 결제사).
 * 조립만 한다 — `useSubscribeFlow().view`(서버 미리보기 판정)로 features/billing 컴포넌트를 고른다.
 * 헤더는 모든 단계에서 로고 + "‹ 설정" 뒤로 가기(BILL-3A `504:970`, 탭 없음). checkout은 Title 1 "구독 결제" 가운데 `<h1>` +
 * Title 3 "구독 관리" + [현재 플랜 카드(왼쪽), 구독 신청 카드(오른쪽)] 두 칸(`lg` 미만 1열). 다른 단계는 각 카드 제목이 `<h1>` 그대로.
 */
export function SubscribePage() {
  const flow = useSubscribeFlow();
  const { view, preview } = flow;

  return (
    <AppPageShell
      header="back"
      back={{ to: "/settings", label: "설정" }}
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
        <div className={PAGE_STACK}>
          <ScreenTitle size="title1" align="center" title="구독 결제" />
          <div className={`${CHECKOUT_PAGE_CONTENT} flex flex-col gap-3`}>
            <h2 className={TITLE3}>구독 관리</h2>
            <div className={PLAN_CHECKOUT_COLUMNS}>
              <SubscribePlanCard preview={preview} />
              <CheckoutStep preview={preview} onStepChanged={flow.refresh} />
            </div>
          </div>
        </div>
      ) : null}
      {view === "retry" && preview ? (
        <RetryPaymentCard preview={preview} retry={flow.retry} onUseNewCard={flow.chooseNewCard} />
      ) : null}
    </AppPageShell>
  );
}
