import { useEffect, useRef } from "react";
import { TABLE_CELL, TABLE_LAST_CELL, TABLE_ROW, TABLE_SCROLL, TABLE_TEXT } from "../history-table/historyTableStyles";

/** 크레딧 내역 한 행의 표시값. 모두 이미 화면 문구로 바꾼 글자다(계산·형식 변환은 features가 맡는다). */
export interface CreditHistoryTableRow {
  id: string;
  /** 일시(예: "2026.12.22 14:05", KST). */
  occurredAt: string;
  /** 내용(예: "충전"·"문제 풀이"). */
  label: string;
  /** 증감(예: "+320"·"−10"). */
  delta: string;
  /** 직후 잔액(예: "310"). */
  balanceAfter: string;
}

interface CreditHistoryTableProps {
  rows: readonly CreditHistoryTableRow[];
  caption?: string;
  /** 이 id의 행에 초점을 준다("더 보기"로 붙은 첫 행). `PaymentTable`과 같은 규칙. */
  focusRowId?: string | null;
}

/** 열별 글자 색·굵기는 결제 내역 표(`PaymentTable`, Figma `491:341`)의 같은 역할 열을 따른다(11B Figma 대기 — 임시 틀). */
const COLUMN_STYLES = {
  occurredAt: `${TABLE_CELL} text-label-secondary font-normal`,
  label: `${TABLE_CELL} text-label-primary font-normal`,
  delta: `${TABLE_CELL} text-label-primary font-[590]`,
  balanceAfter: `${TABLE_LAST_CELL} text-label-secondary font-normal`,
} as const;

/**
 * 크레딧 사용 내역 표(11B 임시 — 결제 내역 표와 같은 네이티브 `<table>` 틀). 머리글 `<th scope="col">` 4개, 표 이름은 sr-only `<caption>`.
 * 좁은 폭에서는 표만 가로 스크롤한다. 빈 상태는 부르는 쪽이 표 대신 그린다.
 */
export function CreditHistoryTable({ rows, caption = "크레딧 사용 내역", focusRowId = null }: CreditHistoryTableProps) {
  const focusRowRef = useRef<HTMLTableRowElement>(null);

  useEffect(() => {
    if (focusRowId) focusRowRef.current?.focus();
  }, [focusRowId]);

  return (
    <div className={TABLE_SCROLL}>
      <table className={TABLE_TEXT}>
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className={TABLE_ROW}>
            <th scope="col" className={COLUMN_STYLES.occurredAt}>일시</th>
            <th scope="col" className={COLUMN_STYLES.label}>내용</th>
            <th scope="col" className={COLUMN_STYLES.delta}>크레딧</th>
            <th scope="col" className={COLUMN_STYLES.balanceAfter}>잔액</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} className={TABLE_ROW} {...(row.id === focusRowId ? { ref: focusRowRef, tabIndex: -1 } : {})}>
              <td className={COLUMN_STYLES.occurredAt}>{row.occurredAt}</td>
              <td className={COLUMN_STYLES.label}>{row.label}</td>
              <td className={COLUMN_STYLES.delta}>{row.delta}</td>
              <td className={COLUMN_STYLES.balanceAfter}>{row.balanceAfter}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
