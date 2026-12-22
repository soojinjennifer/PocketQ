import { ManageStatusView } from "../../features/billing/ManageStatusView";
import { CreditHistoryList } from "../../features/billing/credits/CreditHistoryList";
import { useCreditHistory } from "../../features/billing/credits/useCreditHistory";
import { AppPageShell } from "../../shared/ui/page-shell/AppPageShell";
import { TitledPage } from "../../shared/ui/page-shell/TitledPage";

/**
 * `/billing/credits/history`(11B 크레딧 사용 내역 — Figma 대기, 결제 내역 BILL-11과 같은 틀). 설정에서만 진입. 조립만 한다.
 */
export function CreditHistoryPage() {
  const { state, loadMore, retry } = useCreditHistory();
  return (
    <AppPageShell header="back" back={{ to: "/settings", label: "설정" }} align={state.kind === "ready" ? "top" : "center"}>
      {state.kind === "ready" ? (
        <TitledPage title="크레딧 사용 내역" sectionTitle="충전·사용 내역" width="history">
          <CreditHistoryList
            items={state.items}
            hasMore={state.nextCursor !== null}
            loadingMore={state.loadingMore}
            moreError={state.moreError}
            onLoadMore={() => void loadMore()}
            focusItemId={state.focusItemId}
          />
        </TitledPage>
      ) : state.kind === "error" ? (
        <ManageStatusView kind="error" message={state.message} onRetry={retry} />
      ) : (
        <ManageStatusView kind="loading" />
      )}
    </AppPageShell>
  );
}
