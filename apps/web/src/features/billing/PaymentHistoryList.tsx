import { useMemo } from "react";
import type { PaymentItem } from "shared-types";
import { Button } from "../../shared/ui/button/Button";
import { PanelCard } from "../../shared/ui/card/PanelCard";
import { InlineAlert } from "../../shared/ui/inline-alert/InlineAlert";
import { CENTERED_PILL, FOOTNOTE } from "../../shared/ui/page-shell/layoutStyles";
import { PaymentRowsTable } from "./PaymentRowsTable";
import { toPaymentTableRows } from "./paymentRows";

interface PaymentHistoryListProps {
  items: readonly PaymentItem[];
  hasMore: boolean;
  loadingMore: boolean;
  moreError: string | null;
  onLoadMore: () => void;
  /** "더 보기"로 붙은 첫 항목 id(초점 대상). */
  focusItemId: string | null;
}

/** BILL-11 카드 아래 안내(Figma 레이어 "안내(초안)" — DN-14 오너 확인 항목). */
const RECEIPT_FOOTNOTE = "영수증(청구서)은 토스페이먼츠 영수증 페이지로 열려요.";

/**
 * BILL-11 결제 내역·청구서 본문(`494:853`) — `PanelCard table` 안 `PaymentTable` 전체(실패 행 포함, DQ-10) + Footnote.
 * 다음 페이지가 있으면 "더 보기"(pill-glass, DN-8) — 불러오는 동안 비활성, 불러오면 새로 붙은 첫 행으로 초점(DN-19).
 */
export function PaymentHistoryList({
  items,
  hasMore,
  loadingMore,
  moreError,
  onLoadMore,
  focusItemId,
}: PaymentHistoryListProps) {
  const rows = useMemo(() => toPaymentTableRows(items), [items]);
  return (
    <div className="flex w-full max-w-[720px] flex-col gap-2">
      <PanelCard variant="table">
        <PaymentRowsTable rows={rows} caption="결제 내역·청구서" focusRowId={focusItemId} />
      </PanelCard>
      <p className={FOOTNOTE}>{RECEIPT_FOOTNOTE}</p>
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
