import type { ReactNode } from "react";

interface ScreenTitleProps {
  title: string;
  /** 제목 id — 라디오 그룹·카드의 `aria-labelledby`로 쓴다. */
  id?: string;
  description?: ReactNode;
  align?: "start" | "center";
}

/** 결제·설정·보호자 화면 제목 묶음 — Title 2(22/28 Bold) `<h1>` + Subheadline(15/20 secondary) 설명. */
export function ScreenTitle({ title, id, description, align = "start" }: ScreenTitleProps) {
  return (
    <div
      className={
        align === "center"
          ? "flex flex-col gap-4 text-center break-keep"
          : "flex flex-col gap-4 break-keep"
      }
    >
      <h1 id={id} className="text-label-primary text-[22px] leading-[28px] font-bold">
        {title}
      </h1>
      {description ? (
        <p className="text-label-secondary text-[15px] leading-[20px]">{description}</p>
      ) : null}
    </div>
  );
}
