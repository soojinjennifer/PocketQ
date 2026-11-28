import { useId } from "react";
import { PanelCard } from "../../shared/ui/card/PanelCard";
import { FOOTNOTE, HEADLINE } from "../../shared/ui/page-shell/layoutStyles";
import type { PaymentTableRow } from "../../shared/ui/payment-table/PaymentTable";
import { PaymentRowsTable } from "./PaymentRowsTable";

interface RecentPaymentsCardProps {
  rows: readonly PaymentTableRow[];
  /** 카드 아래 안내(Apple 영수증, BILL-8D). */
  footnote: string | null;
}

/**
 * BILL-8A History Card(`507:3502`) — `<h3>` "결제내역" + `PaymentTable` 최근 결제(서버 1건, DN-5). "전체 보기" 링크 없음(메모 `513:961`).
 * 0건이면 표 대신 "결제 내역이 없어요".
 */
export function RecentPaymentsCard({ rows, footnote }: RecentPaymentsCardProps) {
  const titleId = useId();
  return (
    <div className="flex w-full flex-col gap-2">
      <PanelCard variant="form" as="section" aria-labelledby={titleId}>
        <h3 id={titleId} className={HEADLINE}>
          결제내역
        </h3>
        <PaymentRowsTable rows={rows} />
      </PanelCard>
      {footnote ? <p className={FOOTNOTE}>{footnote}</p> : null}
    </div>
  );
}
