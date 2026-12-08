import type { HTMLAttributes, ReactNode } from "react";

type PanelCardVariant = "form" | "list" | "table";
type PanelCardTag = "div" | "section";
type PanelCardTone = "default" | "light-green";

interface PanelCardProps extends Omit<HTMLAttributes<HTMLElement>, "className" | "children"> {
  /**
   * form: 안쪽 24px·간격 16px(구독 신청·보호자 화면), list: 좌우 24px·위아래 8px(설정 메뉴 목록),
   * table: 좌우 24px·위아래 16px(결제 내역·청구서 BILL-11 `494:861`, 안에 `PaymentTable`).
   */
  variant: PanelCardVariant;
  /**
   * 표면 색. 기본 `"default"`는 흰 `bg-bg-elevated`(기존 DOM 그대로). `"light-green"`은 보호자 정보 입력 카드
   * (BILL-5A `Guardian Form` `507:3071`, Figma 변수 `light green`) — 흰 입력칸이 카드와 구분된다(D-2 해소).
   */
  tone?: PanelCardTone;
  as?: PanelCardTag;
  /** 레이아웃 전용 추가 클래스(`items-center text-center` 등). 표면(배경·모서리·여백)은 바꾸지 않는다. */
  className?: string;
  children: ReactNode;
}

const TONE_STYLES: Record<PanelCardTone, string> = {
  default: "bg-bg-elevated",
  "light-green": "bg-fill-light-green",
};

const VARIANT_STYLES: Record<PanelCardVariant, (background: string) => string> = {
  form: (background) => `flex w-full flex-col gap-4 rounded-[16px] ${background} p-6`,
  list: (background) => `flex w-full flex-col rounded-[16px] ${background} px-6 py-2`,
  table: (background) => `flex w-full flex-col rounded-[16px] ${background} px-6 py-4`,
};

/**
 * 결제 화면 카드(Figma `494:491`·`504:968`, `radius/16`). 그림자 없음 — `ElevatedCard`(14px·p-4·그림자)와 다른 표면이다.
 * 폭은 부모가 `max-w-*`로 정한다.
 */
export function PanelCard({
  variant,
  tone = "default",
  as: Tag = "div",
  className,
  children,
  ...rest
}: PanelCardProps) {
  const surface = VARIANT_STYLES[variant](TONE_STYLES[tone]);
  return (
    <Tag className={className ? `${surface} ${className}` : surface} {...rest}>
      {children}
    </Tag>
  );
}
