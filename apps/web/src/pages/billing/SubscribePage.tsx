import { AgeDeclarationStep } from "../../features/billing/AgeDeclarationStep";
import { CheckoutStep } from "../../features/billing/CheckoutStep";
import { isCenteredSubscribeView } from "../../features/billing/deriveSubscribeView";
import { GuardianRequestForm } from "../../features/billing/GuardianRequestForm";
import { GuardianWaitingDialog } from "../../features/billing/GuardianWaitingDialog";
import { PaymentResultView } from "../../features/billing/PaymentResultView";
import { RetryResultModal } from "../../features/billing/RetryResultModal";
import { RetryPaymentCard } from "../../features/billing/RetryPaymentCard";
import { SubscribePlanCard } from "../../features/billing/SubscribePlanCard";
import { SubscribeStatusNotice } from "../../features/billing/SubscribeStatusNotice";
import { useSubscribeFlow } from "../../features/billing/useSubscribeFlow";
import { LoadingMark } from "../../shared/ui/loading-mark/LoadingMark";
import { AppPageShell } from "../../shared/ui/page-shell/AppPageShell";
import { PLAN_CHECKOUT_COLUMNS } from "../../shared/ui/page-shell/layoutStyles";
import { TitledPage } from "../../shared/ui/page-shell/TitledPage";

/**
 * `/billing/subscribe`(Figma `517:1209` 연령 / `504:968`·`504:1562` 신청 / `507:3062` 보호자 입력 / `507:3128` 대기 팝업 / `491:553` 다른 결제사).
 * 조립만 한다 — `useSubscribeFlow().view`(서버 미리보기 판정)로 features/billing 컴포넌트를 고른다.
 * 헤더는 모든 단계에서 로고 + "‹ 설정" 뒤로 가기(BILL-3A `504:970`, 탭 없음). checkout·retry·guardianForm은 공통 틀 `TitledPage`
 * (h1 → h2 섹션 제목 → 카드 `<h3>`): checkout·retry는 "구독 결제" > "구독 관리" + [현재 플랜 카드(왼쪽), 구독 신청/재결제 카드(오른쪽)]
 * 두 칸(`lg` 미만 1열, retry는 Figma 프레임 없음 — checkout과 같은 틀), guardianForm(5A)은 "보호자 동의" > "보호자 동의 요청" + 입력 카드.
 * 다른 단계(연령·안내)는 각 카드 제목이 `<h1>` 그대로.
 * 팝업(배경·헤더 `inert`): 대기(5B)는 5A 틀 위 `GuardianWaitingDialog`, 재결제 처리 중은 결제 처리 중 팝업(7A, Q-19 오너 확정 2026-12-09 — 버튼 문구 "결제 다시 시도" 유지), 재결제 결과는 7B/7C 모달.
 */
export function SubscribePage() {
  const flow = useSubscribeFlow();
  const { view, preview } = flow;
  const waiting = view === "guardianWaiting";
  const retryProcessing = view === "retry" && flow.retry.state.kind === "processing";

  return (
    <AppPageShell
      header="back"
      back={{ to: "/settings", label: "설정" }}
      align={isCenteredSubscribeView(view) ? "center" : "top"}
      inert={flow.retryResult !== null || waiting || retryProcessing}
      overlay={
        <>
          {waiting ? (
            <GuardianWaitingDialog
              lastRequest={flow.lastGuardianRequest}
              onResend={flow.submitGuardian}
              onEdit={flow.editGuardian}
              onSettled={flow.refresh}
            />
          ) : null}
          {retryProcessing ? <PaymentResultView kind="processing" actionLabel="결제 다시 시도" /> : null}
          <RetryResultModal result={flow.retryResult} onRetryAgain={flow.retryAgain} />
        </>
      }
    >
      {view === "loading" ? <LoadingMark label="구독 정보를 불러오는 중" /> : null}
      {view === "error" ||
      view === "unavailable" ||
      view === "freeAccessActive" ||
      view === "minorUnavailable" ||
      view === "otherProvider" ||
      view === "alreadySubscribed" ? (
        <SubscribeStatusNotice kind={view} onRetry={flow.refresh} otherProvider={preview?.otherProvider ?? null} />
      ) : null}
      {view === "age" ? <AgeDeclarationStep onSubmit={flow.declareAge} /> : null}
      {view === "guardianForm" || waiting ? (
        // 대기(5B) 배경은 5A와 같은 틀의 빈 폼(inert). key로 단계마다 새로 마운트 — 보낸 뒤 폼의 전송 중 상태가 "정보 수정"으로 이어지지 않게.
        <TitledPage
          key={waiting ? "guardian-waiting-backdrop" : "guardian-form"}
          title="보호자 동의"
          sectionTitle="보호자 동의 요청"
          width="flow"
        >
          <GuardianRequestForm
            onSubmit={flow.submitGuardian}
            onCancel={
              !waiting && preview?.blocker === "guardian_pending" ? flow.cancelEditGuardian : undefined
            }
          />
        </TitledPage>
      ) : null}
      {view === "checkout" && preview ? (
        <TitledPage title="구독 결제" sectionTitle="구독 관리" width="checkout">
          <div className={PLAN_CHECKOUT_COLUMNS}>
            <SubscribePlanCard preview={preview} />
            <CheckoutStep preview={preview} onStepChanged={flow.refresh} />
          </div>
        </TitledPage>
      ) : null}
      {view === "retry" && preview ? (
        <TitledPage title="구독 결제" sectionTitle="구독 관리" width="checkout">
          <div className={PLAN_CHECKOUT_COLUMNS}>
            <SubscribePlanCard preview={preview} retry />
            <RetryPaymentCard preview={preview} retry={flow.retry} onUseNewCard={flow.chooseNewCard} />
          </div>
        </TitledPage>
      ) : null}
    </AppPageShell>
  );
}
