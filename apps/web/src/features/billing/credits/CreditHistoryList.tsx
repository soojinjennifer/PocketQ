import { TABLE_EMPTY_TEXT } from "../../../shared/ui/history-table/historyTableStyles";
import { useMemo } from "react";
import type { CreditHistoryItem } from "shared-types";
import { Button } from "../../../shared/ui/button/Button";
import { PanelCard } from "../../../shared/ui/card/PanelCard";
import { CreditHistoryTable } from "../../../shared/ui/credit-history-table/CreditHistoryTable";
import { InlineAlert } from "../../../shared/ui/inline-alert/InlineAlert";
import { CENTERED_PILL } from "../../../shared/ui/page-shell/layoutStyles";
import { CREDIT_HISTORY_EMPTY_MESSAGE, toCreditHistoryRows } from "./creditHistoryRows";

interface CreditHistoryListProps {
  items: readonly CreditHistoryItem[];
  hasMore: boolean;
  loadingMore: boolean;
  moreError: string | null;
  onLoadMore: () => void;
  focusItemId: string | null;
}

/**
 * 크레딧 사용 내역 본문(11B — Figma 대기, 결제 내역 BILL-11 본문과 같은 틀). `PanelCard table` 안 표 + "더 보기"(pill-glass).
 * 빈 상태는 표 대신 한 줄(결제 내역 빈 상태와 같은 글자 스타일).
 */
export function CreditHistoryList({ items, hasMore, loadingMore, moreError, onLoadMore, focusItemId }: CreditHistoryListProps) {
  const rows = useMemo(() => toCreditHistoryRows(items), [items]);
  return (
    <div className="flex w-full flex-col gap-2">
      <PanelCard variant="table">
        {rows.length === 0 ? (
          <p className={TABLE_EMPTY_TEXT}>{CREDIT_HISTORY_EMPTY_MESSAGE}</p>
        ) : (
          <CreditHistoryTable rows={rows} focusRowId={focusItemId} />
        )}
      </PanelCard>
      <InlineAlert message={moreError} align="center" />
      {hasMore ? (
        <Button
          variant="pill-glass"
          className={CENTERED_PILL}
          disabled={loadingMore}
          aria-busy={loadingMore || undefined}
          onClick={onLoadMore}
        >
          더 보기
        </Button>
      ) : null}
    </div>
  );
}
