import { Navigate } from "react-router";
import { CancelSubscriptionModal } from "../../features/billing/CancelSubscriptionModal";
import { CardChangeResultModal } from "../../features/billing/CardChangeResultModal";
import { CurrentPlanCard } from "../../features/billing/CurrentPlanCard";
import { ImmediateRefundModal } from "../../features/billing/ImmediateRefundModal";
import { ManageStatusView } from "../../features/billing/ManageStatusView";
import { RecentPaymentsCard } from "../../features/billing/RecentPaymentsCard";
import { useManageSubscription } from "../../features/billing/useManageSubscription";
import { AppPageShell } from "../../shared/ui/page-shell/AppPageShell";
import { TWO_COLUMN_EQUAL } from "../../shared/ui/page-shell/layoutStyles";
import { TitledPage } from "../../shared/ui/page-shell/TitledPage";

/**
 * `/billing/manage`(BILL-8A `507:3480` / 8B `491:398` / 8C `491:446` / 8D `491:487` / 8E `513:822` / 8F `513:874`). 조립만 한다 —
 * 상태·동작은 `useManageSubscription`, 상태별 표시는 `deriveManageView`. 헤더는 로고 + "설정" 뒤로 가기(DN-1), 본문은 공통 틀
 * `TitledPage`(h1 "구독 결제" > h2 "구독 관리" > 카드 `<h3>`). 알림용 `role="status"`는 틀 밖 형제(DOM 순서 불변).
 */
export function ManageSubscriptionPage() {
  const manage = useManageSubscription();
  const { pageState } = manage;

  if (pageState.kind === "redirect") return <Navigate to={pageState.to} replace />;

  const cardChangeOutcome = pageState.kind === "ready" ? manage.cardChangeResult.outcome : null;
  const immediateState = manage.immediateRefund.state;
  const modalOpen =
    (pageState.kind === "ready" && manage.cancelModal.open) || cardChangeOutcome !== null || immediateState.kind !== "closed";

  return (
    <AppPageShell
      header="back"
      back={{ to: "/settings", label: "설정" }}
      align={pageState.kind === "ready" ? "top" : "center"}
      inert={modalOpen}
      overlay={
        pageState.kind === "ready" ? (
          <>
            {manage.cancelModal.open ? (
              <CancelSubscriptionModal
                untilLabel={pageState.view.cancelUntilLabel}
                onConfirm={manage.cancelModal.confirm}
                onKeep={manage.cancelModal.keep}
                onChooseImmediate={manage.cancelModal.chooseImmediate}
                busy={manage.cancelModal.busy}
              />
            ) : null}
            {immediateState.kind !== "closed" ? (
              <ImmediateRefundModal
                state={immediateState}
                onSubmit={manage.immediateRefund.submit}
                onClose={manage.immediateRefund.close}
              />
            ) : null}
            {cardChangeOutcome ? (
              <CardChangeResultModal
                outcome={cardChangeOutcome}
                onClose={manage.cardChangeResult.close}
                onRetry={manage.cardChangeResult.retry}
              />
            ) : null}
          </>
        ) : null
      }
    >
      {pageState.kind === "ready" ? (
        <>
          <TitledPage title="구독 결제" sectionTitle="구독 관리" width="wide">
            <div className={TWO_COLUMN_EQUAL}>
              <CurrentPlanCard
                rows={pageState.view.planRows}
                notice={pageState.view.notice}
                guardianNotice={pageState.view.guardianNotice}
                buttons={pageState.view.buttons}
                busy={manage.busy}
                onButton={manage.onButton}
                error={manage.error}
                retryConsentRequired={manage.retryConsentRequired}
                focusTarget={manage.focusTarget}
                onFocused={manage.clearFocusTarget}
              />
              <RecentPaymentsCard
                rows={pageState.view.recentPayments}
                footnote={pageState.view.paymentsFootnote}
              />
            </div>
          </TitledPage>
          <p role="status" className="sr-only">
            {manage.announcement ?? ""}
          </p>
        </>
      ) : pageState.kind === "error" ? (
        <ManageStatusView kind="error" message={pageState.message} onRetry={() => void manage.reload()} />
      ) : (
        <ManageStatusView kind="loading" />
      )}
    </AppPageShell>
  );
}
