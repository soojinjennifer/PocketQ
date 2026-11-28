import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PaymentTable, type PaymentTableRow } from "./PaymentTable";

const TOSS_ROW: PaymentTableRow = {
  id: "order-1",
  paidDate: "2026.12.30",
  period: "12.30 ~ 1.29",
  amount: "27,000원",
  status: "완료",
  receiptUrl: "https://receipt.example/1",
};

const APPLE_ROW: PaymentTableRow = {
  id: "apple-1",
  paidDate: "2026.11.30",
  period: "11.30 ~ 12.29",
  amount: "27,000원",
  status: "완료",
};

describe("PaymentTable", () => {
  it("네이티브 table + sr-only caption + 열 머리글 5개", () => {
    render(<PaymentTable rows={[TOSS_ROW]} />);
    const table = screen.getByRole("table", { name: "결제내역" });
    expect(table.querySelector("caption")).toHaveClass("sr-only");
    const headers = within(table).getAllByRole("columnheader");
    expect(headers.map((h) => h.textContent)).toEqual(["결제일", "이용 기간", "금액", "상태", "영수증"]);
    headers.forEach((h) => expect(h).toHaveAttribute("scope", "col"));
  });

  it("caption prop으로 표 이름을 바꿀 수 있다", () => {
    render(<PaymentTable rows={[TOSS_ROW]} caption="결제 내역·청구서" />);
    expect(screen.getByRole("table", { name: "결제 내역·청구서" })).toBeInTheDocument();
  });

  it("행 값은 받은 글자 그대로, 상태는 글자만(배지 없음), 행마다 separator 아래 선", () => {
    render(<PaymentTable rows={[TOSS_ROW]} />);
    const rows = screen.getAllByRole("row");
    expect(rows).toHaveLength(2);
    const cells = within(rows[1]!).getAllByRole("cell");
    expect(cells.map((c) => c.textContent)).toEqual([
      "2026.12.30",
      "12.30 ~ 1.29",
      "27,000원",
      "완료",
      "보기",
    ]);
    expect(cells[3]!.children).toHaveLength(0);
    rows.forEach((row) => expect(row).toHaveClass("border-b", "border-separator"));
  });

  it("열별 색·굵기(Figma 491:341) — 머리 행도 같다, 영수증 열은 오른쪽 정렬·brand", () => {
    render(<PaymentTable rows={[TOSS_ROW]} />);
    const cells = within(screen.getAllByRole("row")[1]!).getAllByRole("cell");
    expect(cells[0]).toHaveClass("text-label-primary", "font-normal", "py-3", "pr-3");
    expect(cells[1]).toHaveClass("text-label-secondary", "font-normal");
    expect(cells[2]).toHaveClass("text-label-primary", "font-[590]");
    expect(cells[3]).toHaveClass("text-label-primary", "font-normal");
    expect(cells[4]).toHaveClass("text-brand", "font-[590]", "text-right");
    expect(cells[4]).not.toHaveClass("pr-3");
    expect(screen.getByRole("columnheader", { name: "영수증" })).toHaveClass("text-brand", "font-[590]");
    expect(screen.getByRole("columnheader", { name: "결제일" })).toHaveClass("text-left", "font-normal");
  });

  it("영수증 링크: 새 탭, noopener, 이름에 결제일 + '(새 탭)', 밑줄 없음, 44px 보완", () => {
    render(<PaymentTable rows={[TOSS_ROW]} />);
    const link = screen.getByRole("link", { name: "보기 2026.12.30 영수증 (새 탭)" });
    expect(link).toHaveAttribute("href", "https://receipt.example/1");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link).toHaveClass("min-h-11", "focus-visible:ring-2");
    // 터치 폭 44px(min-w-11) — 오른쪽 정렬 칸이라 글자는 오른쪽에 붙인다.
    expect(link).toHaveClass("min-w-11", "justify-end");
    expect(link).not.toHaveClass("underline");
  });

  it("영수증 주소가 없는 행(Apple)은 링크 없이 '-'", () => {
    render(<PaymentTable rows={[TOSS_ROW, APPLE_ROW]} />);
    const appleRow = screen.getAllByRole("row")[2]!;
    expect(within(appleRow).queryByRole("link")).not.toBeInTheDocument();
    expect(within(appleRow).getAllByRole("cell")[4]).toHaveTextContent(/^-$/);
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });

  it("좁은 폭에서는 표만 가로 스크롤(래퍼 overflow-x-auto)", () => {
    render(<PaymentTable rows={[TOSS_ROW]} />);
    expect(screen.getByRole("table").parentElement).toHaveClass("w-full", "overflow-x-auto");
  });
});
