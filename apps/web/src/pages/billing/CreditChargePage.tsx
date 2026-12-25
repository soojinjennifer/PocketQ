import { AgeDeclarationStep } from "../../features/billing/AgeDeclarationStep";
import { creditAgeDeclarationCopy } from "../../features/billing/credits/creditAgeCopy";
import { CreditChargeForm } from "../../features/billing/credits/CreditChargeForm";
import { CREDIT_GUARDIAN_COPY } from "../../features/billing/credits/creditGuardian";
import { CreditStatusNotice } from "../../features/billing/credits/CreditStatusNotice";
import { isCenteredCreditView } from "../../features/billing/credits/deriveCreditChargeView";
import { useCreditChargeFlow } from "../../features/billing/credits/useCreditChargeFlow";
import { GuardianRequestForm } from "../../features/billing/GuardianRequestForm";
import { GuardianWaitingDialog } from "../../features/billing/GuardianWaitingDialog";
import { fetchCreditGuardianCurrent } from "../../shared/api/billingCredits";
import { LoadingMark } from "../../shared/ui/loading-mark/LoadingMark";
import { AppPageShell } from "../../shared/ui/page-shell/AppPageShell";
import { TitledPage } from "../../shared/ui/page-shell/TitledPage";

/**
 * `/billing/credits?returnTo=`(BILL-12B, Figma `592:1036`). 조립만 한다 — 단계는 `useCreditChargeFlow().view`(서버 미리보기 판정).
 * 라우트에서 `CreditsOpenGate`가 감싸 충전이 닫혀 있으면 NotFound 화면이 대신 그려진다(D-W1).
 * 헤더는 로고 + "‹ {돌아갈 화면}". 충전 단계는 `TitledPage`("크레딧 충전" h1 → "충전권" h2 → 카드 두 장 h3, 가로 1194에서도 한 칸 786).
 * 만 19세 미만 충전 닫힘·승인 중·조회 실패는 안내 카드만(충전 UI 없음), 연령 미신고는 연령 확인 단계.
 * 만 19세 미만(레인 ④ L4-2~L4-10): 충전권 선택 → 보호자 정보 입력 → 대기 팝업(배경은 빈 입력 폼, 5B와 같은 틀) → 동의가 오면 결제.
 */
export function CreditChargePage() {
  const flow = useCreditChargeFlow();
  const { view, preview } = flow;

  const waiting = view === "guardianWaiting";

  return (
    <AppPageShell
      header="back"
      back={flow.back}
      align={isCenteredCreditView(view) ? "center" : "top"}
      inert={waiting}
      overlay={
        waiting ? (
          <GuardianWaitingDialog
            lastRequest={flow.lastGuardianRequest}
            onResend={flow.submitGuardian}
            onEdit={flow.editGuardian}
            onSettled={flow.settleGuardian}
            description={CREDIT_GUARDIAN_COPY.waiting}
            fetchCurrent={fetchCreditGuardianCurrent}
          />
        ) : null
      }
    >
      {view === "loading" || view === "closed" ? <LoadingMark label="충전 정보를 불러오는 중" /> : null}
      {view === "error" || view === "minorUnavailable" || view === "inProgress" || view === "empty" ? (
        <CreditStatusNotice kind={view} onReload={flow.refresh} returnTo={flow.returnTo} />
      ) : null}
      {view === "age" ? <AgeDeclarationStep onSubmit={flow.declareAge} copy={creditAgeDeclarationCopy(preview?.minorPurchaseOpen === true)} /> : null}
      {view === "guardianForm" || waiting ? (
        <TitledPage
          key={waiting ? "guardian-waiting-backdrop" : "guardian-form"}
          title="보호자 동의"
          sectionTitle="보호자 동의 요청"
          width="flow"
        >
          <GuardianRequestForm
            onSubmit={flow.submitGuardian}
            onCancel={waiting ? undefined : flow.backToPacks}
            description={CREDIT_GUARDIAN_COPY.form}
          />
        </TitledPage>
      ) : null}
      {view === "checkout" && preview ? (
        <TitledPage title="크레딧 충전" sectionTitle="충전권" width="credit">
          <CreditChargeForm
            preview={preview}
            returnTo={flow.returnTo}
            onReload={flow.refresh}
            onRequestGuardian={flow.openGuardianForm}
          />
        </TitledPage>
      ) : null}
    </AppPageShell>
  );
}
