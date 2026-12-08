import type { ReactNode, Ref } from "react";

type ScreenTitleSize = "title2" | "title1";
type ScreenTitleTag = "h1" | "h2" | "h3";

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
  /**
   * 제목 태그. 기본 `"h1"`(기존 DOM 그대로). 페이지에 Title 1 `<h1>`이 따로 있는 카드 제목(구독 신청 카드 등)은 `"h2"`·`"h3"`로
   * 써서 한 화면에 `<h1>`이 둘 생기지 않게 한다. 글자 크기는 `size`가 정한다.
   */
  as?: ScreenTitleTag;
  /**
   * 제목 요소 ref + 프로그램 초점 대상(`tabIndex=-1`, 탭 순서 밖). 결과 화면이 바뀐 뒤 초점을 제목으로 옮길 때만 쓴다
   * (보호자 결과 6B~6D). 없으면 기존 DOM 그대로.
   */
  headingRef?: Ref<HTMLHeadingElement>;
}

/** 제목 아래 설명 — Subheadline(15/20) secondary. 팝업 제목 아래 설명(연령 확인 팝업)도 같은 스타일을 쓴다. */
export const SCREEN_DESCRIPTION_STYLE = "text-label-secondary text-[15px] leading-[20px]";

const TITLE_SIZE_STYLE: Record<ScreenTitleSize, string> = {
  title2: "text-[22px] leading-[28px]",
  title1: "text-[28px] leading-[34px]",
};

/** 결제·설정·보호자 화면 제목 묶음 — Title 2(22/28) 또는 Title 1(28/34) Bold `<h1>`(또는 `<h2>`) + Subheadline(15/20 secondary) 설명. */
export function ScreenTitle({
  title,
  id,
  description,
  align = "start",
  size = "title2",
  as: Heading = "h1",
  headingRef,
}: ScreenTitleProps) {
  return (
    <div
      className={
        align === "center"
          ? "flex flex-col gap-4 text-center break-keep"
          : "flex flex-col gap-4 break-keep"
      }
    >
      <Heading
        id={id}
        ref={headingRef}
        tabIndex={headingRef ? -1 : undefined}
        className={`text-label-primary ${TITLE_SIZE_STYLE[size]} font-bold`}
      >
        {title}
      </Heading>
      {description ? (
        <p className={SCREEN_DESCRIPTION_STYLE}>{description}</p>
      ) : null}
    </div>
  );
}
