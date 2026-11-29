import type { ReactNode } from "react";

type ScreenTitleSize = "title2" | "title1";

interface ScreenTitleProps {
  title: string;
  /** 제목 id — 라디오 그룹·카드의 `aria-labelledby`로 쓴다. */
  id?: string;
  description?: ReactNode;
  align?: "start" | "center";
  /**
   * 제목 글자 크기. 기본 `"title2"`(22/28 Bold)는 기존 결제·설정·보호자 화면 DOM을 그대로 유지한다.
   * `"title1"`(28/34 Bold)은 결제 Phase 3 화면(구독 결제 BILL-8A·결제 내역·청구서 BILL-11) 가운데 제목이다.
   */
  size?: ScreenTitleSize;
}

/** 제목 아래 설명 — Subheadline(15/20) secondary. 팝업 제목 아래 설명(연령 확인 팝업)도 같은 스타일을 쓴다. */
export const SCREEN_DESCRIPTION_STYLE = "text-label-secondary text-[15px] leading-[20px]";

const TITLE_SIZE_STYLE: Record<ScreenTitleSize, string> = {
  title2: "text-[22px] leading-[28px]",
  title1: "text-[28px] leading-[34px]",
};

/** 결제·설정·보호자 화면 제목 묶음 — Title 2(22/28) 또는 Title 1(28/34) Bold `<h1>` + Subheadline(15/20 secondary) 설명. */
export function ScreenTitle({ title, id, description, align = "start", size = "title2" }: ScreenTitleProps) {
  return (
    <div
      className={
        align === "center"
          ? "flex flex-col gap-4 text-center break-keep"
          : "flex flex-col gap-4 break-keep"
      }
    >
      <h1 id={id} className={`text-label-primary ${TITLE_SIZE_STYLE[size]} font-bold`}>
        {title}
      </h1>
      {description ? (
        <p className={SCREEN_DESCRIPTION_STYLE}>{description}</p>
      ) : null}
    </div>
  );
}
