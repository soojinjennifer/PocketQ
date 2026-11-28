import { Navigate } from "react-router";
import { CancelSubscriptionModal } from "../../features/billing/CancelSubscriptionModal";
import { CardChangeResultModal } from "../../features/billing/CardChangeResultModal";
import { CurrentPlanCard } from "../../features/billing/CurrentPlanCard";
import { ManageStatusView } from "../../features/billing/ManageStatusView";
import { RecentPaymentsCard } from "../../features/billing/RecentPaymentsCard";
import { useManageSubscription } from "../../features/billing/useManageSubscription";
import { AppPageShell } from "../../shared/ui/page-shell/AppPageShell";
import { TITLE3, TWO_COLUMN_EQUAL, WIDE_CONTENT } from "../../shared/ui/page-shell/layoutStyles";
import { ScreenTitle } from "../../shared/ui/screen-title/ScreenTitle";

/**
 * `/billing/manage`(BILL-8A `507:3480` / 8B `491:398` / 8C `491:446` / 8D `491:487` / 8E `513:822` / 8F `513:874`). 조립만 한다 —
 * 상태·동작은 `useManageSubscription`, 상태별 표시는 `deriveManageView`. 헤더는 로고 + "설정" 뒤로 가기(DN-1), 제목 Title 1 가운데.
 */
export function ManageSubscriptionPage() {
  const manage = useManageSubscription();
  const { pageState } = manage;

  if (pageState.kind === "redirect") return <Navigate to={pageState.to} replace />;

  const cardChangeOutcome = pageState.kind === "ready" ? manage.cardChangeResult.outcome : null;
  const modalOpen = (pageState.kind === "ready" && manage.cancelModal.open) || cardChangeOutcome !== null;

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
        <div className="flex w-full flex-col items-center gap-6">
          <ScreenTitle size="title1" align="center" title="구독 결제" />
          <div className={`${WIDE_CONTENT} flex flex-col gap-3`}>
            <h2 className={TITLE3}>구독 관리</h2>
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
          </div>
          <p role="status" className="sr-only">
            {manage.announcement ?? ""}
          </p>
        </div>
      ) : pageState.kind === "error" ? (
        <ManageStatusView kind="error" message={pageState.message} onRetry={() => void manage.reload()} />
      ) : (
        <ManageStatusView kind="loading" />
      )}
    </AppPageShell>
  );
}
