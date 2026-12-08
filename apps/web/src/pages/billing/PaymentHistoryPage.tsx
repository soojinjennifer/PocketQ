import { ManageStatusView } from "../../features/billing/ManageStatusView";
import { PaymentHistoryList } from "../../features/billing/PaymentHistoryList";
import { usePaymentHistory } from "../../features/billing/usePaymentHistory";
import { AppPageShell } from "../../shared/ui/page-shell/AppPageShell";
import { PAGE_STACK } from "../../shared/ui/page-shell/layoutStyles";
import { ScreenTitle } from "../../shared/ui/screen-title/ScreenTitle";

/**
 * `/billing/payments`(BILL-11 `494:841`, 설정에서만 진입). 조립만 한다 — 페이지 나누기는 `usePaymentHistory`, 표는 `PaymentHistoryList`.
 */
export function PaymentHistoryPage() {
  const { state, loadMore, retry } = usePaymentHistory();
  return (
    <AppPageShell header="back" back={{ to: "/settings", label: "설정" }} align={state.kind === "ready" ? "top" : "center"}>
      {state.kind === "ready" ? (
        <div className={PAGE_STACK}>
          <ScreenTitle size="title1" align="center" title="결제 내역·청구서" />
          <PaymentHistoryList
            items={state.items}
            hasMore={state.nextCursor !== null}
            loadingMore={state.loadingMore}
            moreError={state.moreError}
            onLoadMore={() => void loadMore()}
            focusItemId={state.focusItemId}
          />
        </div>
      ) : state.kind === "error" ? (
        <ManageStatusView kind="error" message={state.message} onRetry={retry} />
      ) : (
        <ManageStatusView kind="loading" />
      )}
    </AppPageShell>
  );
}
