import type { HTMLAttributes, ReactNode } from "react";

type PanelCardVariant = "form" | "list" | "table";
type PanelCardTag = "div" | "section";

interface PanelCardProps extends Omit<HTMLAttributes<HTMLElement>, "className" | "children"> {
  /**
   * form: 안쪽 24px·간격 16px(구독 신청·보호자 화면), list: 좌우 24px·위아래 8px(설정 메뉴 목록),
   * table: 좌우 24px·위아래 16px(결제 내역·청구서 BILL-11 `494:861`, 안에 `PaymentTable`).
   */
  variant: PanelCardVariant;
  as?: PanelCardTag;
  /** 레이아웃 전용 추가 클래스(`items-center text-center` 등). 표면(배경·모서리·여백)은 바꾸지 않는다. */
  className?: string;
  children: ReactNode;
}

const VARIANT_STYLES: Record<PanelCardVariant, string> = {
  form: "flex w-full flex-col gap-4 rounded-[16px] bg-bg-elevated p-6",
  list: "flex w-full flex-col rounded-[16px] bg-bg-elevated px-6 py-2",
  table: "flex w-full flex-col rounded-[16px] bg-bg-elevated px-6 py-4",
};

/**
 * 결제 화면 카드(Figma `494:491`·`504:968`, `radius/16`). 그림자 없음 — `ElevatedCard`(14px·p-4·그림자)와 다른 표면이다.
 * 폭은 부모가 `max-w-*`로 정한다.
 */
export function PanelCard({
  variant,
  as: Tag = "div",
  className,
  children,
  ...rest
}: PanelCardProps) {
  const surface = VARIANT_STYLES[variant];
  return (
    <Tag className={className ? `${surface} ${className}` : surface} {...rest}>
      {children}
    </Tag>
  );
}
