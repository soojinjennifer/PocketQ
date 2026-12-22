import { useEffect, useRef } from "react";
import { INLINE_LINK_TOUCH } from "../page-shell/layoutStyles";
import { TEXT_LINK_FOCUS_RING } from "../text-link/textLinkStyle";
import { TABLE_CELL, TABLE_LAST_CELL, TABLE_ROW, TABLE_SCROLL, TABLE_TEXT } from "../history-table/historyTableStyles";

/**
 * 결제 내역 한 행의 표시용 값. 모든 값은 이미 화면 문구로 바꾼 글자다 — 이 컴포넌트는 날짜·금액을 계산하거나 형식을 바꾸지 않는다
 * (서버 타입 → 이 타입 변환은 features/billing이 맡는다).
 */
export interface PaymentTableRow {
  /** React key(주문 id 등). */
  id: string;
  /** 결제일 표시값(예: "2026.12.30"). 영수증 링크의 접근 가능한 이름에도 들어간다. */
  paidDate: string;
  /** 이용 기간 표시값(예: "12.30 ~ 1.29"). */
  period: string;
  /** 금액 표시값(예: "27,000원"). */
  amount: string;
  /** 상태 글자(예: "완료"·"실패"·"취소"·"환불"). 색·배지 없이 글자만 쓴다(DN-6). */
  status: string;
  /** 영수증 링크 주소. 없으면(Apple 결제 등) "-"를 표시한다(DN-10). */
  receiptUrl?: string;
}

interface PaymentTableProps {
  rows: readonly PaymentTableRow[];
  /** 표 이름(화면에는 보이지 않는 `<caption>`). 기본 "결제내역"(Figma 카드 제목). */
  caption?: string;
  /**
   * 이 id의 행에 초점을 준다(`tabIndex=-1`, 프로그램 초점 전용). "더 보기"로 붙은 첫 행처럼 초점이 문서로 떨어지지 않게 할 때 쓴다.
   * 값이 바뀔 때마다 한 번 옮긴다. 없으면(기본) 초점을 건드리지 않는다.
   */
  focusRowId?: string | null;
}

/** 열 사이 간격 `space/12` — 마지막 열(영수증)만 뺀다. */
const CELL = TABLE_CELL;
const LAST_CELL = TABLE_LAST_CELL;

/**
 * 열별 글자 색·굵기(Figma `Billing/Payment Row` `491:341`). 머리 행도 같은 컴포넌트를 재사용하므로 같은 값을 쓴다
 * ("영수증" 머리글도 brand).
 */
const COLUMN_STYLES = {
  paidDate: `${CELL} text-label-primary font-normal`,
  period: `${CELL} text-label-secondary font-normal`,
  amount: `${CELL} text-label-primary font-[590]`,
  status: `${CELL} text-label-primary font-normal`,
  receipt: `${LAST_CELL} text-brand font-[590]`,
} as const;

/** 밑줄 없는 brand Semibold 링크(DN-10) — 색·굵기는 셀에서 물려받는다. */
/** 오른쪽 정렬 칸이라 `justify-end`로 글자 위치는 그대로 두고 터치 폭만 44px로 넓힌다(`min-w-11`, 사후 검수 MUST). */
const RECEIPT_LINK = `${INLINE_LINK_TOUCH} min-w-11 justify-end ${TEXT_LINK_FOCUS_RING}`;

/**
 * 결제 내역 표(Figma `Billing/Payment Row` `491:341` — 구독 결제 BILL-8A 최근 결제, 결제 내역·청구서 BILL-11 전체).
 * 네이티브 `<table>`로 그려 열 정렬은 브라우저 자동 표 레이아웃이 맞춘다(새 폭 값 없음, 메모 `492:513`).
 * 머리글은 `<th scope="col">` 5개, 표 이름은 sr-only `<caption>`. 행마다 `border-b border-separator`.
 * 영수증 링크는 새 탭으로 열리며 접근 가능한 이름은 "보기 {결제일} 영수증 (새 탭)"이다.
 * 좁은 폭에서는 표만 가로 스크롤한다(본문 가로 스크롤 금지). 빈 상태는 부르는 쪽이 표 대신 그린다.
 */
export function PaymentTable({ rows, caption = "결제내역", focusRowId = null }: PaymentTableProps) {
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
            <th scope="col" className={COLUMN_STYLES.paidDate}>결제일</th>
            <th scope="col" className={COLUMN_STYLES.period}>이용 기간</th>
            <th scope="col" className={COLUMN_STYLES.amount}>금액</th>
            <th scope="col" className={COLUMN_STYLES.status}>상태</th>
            <th scope="col" className={COLUMN_STYLES.receipt}>영수증</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.id}
              className={TABLE_ROW}
              {...(row.id === focusRowId ? { ref: focusRowRef, tabIndex: -1 } : {})}
            >
              <td className={COLUMN_STYLES.paidDate}>{row.paidDate}</td>
              <td className={COLUMN_STYLES.period}>{row.period}</td>
              <td className={COLUMN_STYLES.amount}>{row.amount}</td>
              <td className={COLUMN_STYLES.status}>{row.status}</td>
              <td className={COLUMN_STYLES.receipt}>
                {row.receiptUrl ? (
                  // 보이는 글자 "보기"로 시작하는 이름(label-in-name) — 행마다 같은 "보기"가 구분되도록 결제일과 새 탭 안내를 붙인다.
                  <a
                    href={row.receiptUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`보기 ${row.paidDate} 영수증 (새 탭)`}
                    className={RECEIPT_LINK}
                  >
                    보기
                  </a>
                ) : (
                  "-"
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
