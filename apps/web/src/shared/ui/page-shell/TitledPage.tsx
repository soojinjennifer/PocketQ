import { useId, type ReactNode } from "react";
import { ScreenTitle } from "../screen-title/ScreenTitle";
import {
  CHECKOUT_PAGE_CONTENT,
  CREDIT_CHARGE_CONTENT,
  FLOW_CARD,
  HISTORY_CONTENT,
  PAGE_STACK,
  SECTION_GAP,
  TITLE3,
  WIDE_CONTENT,
} from "./layoutStyles";

export type TitledPageWidth = "flow" | "history" | "checkout" | "wide" | "credit";

interface TitledPageProps {
  /** Title 1(28/34 Bold) 가운데 `<h1>` — 화면에 하나. */
  title: string;
  /** Title 3(20/25 590) 왼쪽 `<h2>` — 콘텐츠와 같은 폭. 없으면 제목 행과 region 없이 콘텐츠만. */
  sectionTitle?: string;
  /** 콘텐츠(섹션 제목 포함) 폭. */
  width: TitledPageWidth;
  /** 콘텐츠. 안의 카드 제목은 `<h3>`(`ScreenTitle as="h3"`)로 쓴다. 없으면 제목만(팝업 뒤 배경 — 결제 처리 중 7A). */
  children?: ReactNode;
}

/**
 * flow 560(보호자 동의 5A) · history 720(결제 내역 11) · checkout 600 → `lg` 1040(구독 결제 3A/3B·재결제) · wide 1040(구독 관리 8A)
 * · credit 786(크레딧 충전 12B, 한 칸).
 * 모두 `w-full max-w-*` — iPad 세로·Split View에서는 `AppPageShell` 안쪽 여백까지 줄어든다.
 */
const WIDTH_STYLES: Record<TitledPageWidth, string> = {
  flow: FLOW_CARD,
  history: HISTORY_CONTENT,
  checkout: CHECKOUT_PAGE_CONTENT,
  wide: WIDE_CONTENT,
  credit: CREDIT_CHARGE_CONTENT,
};

/**
 * 결제 영역 페이지 본문 공통 틀(Figma 3A/3B `504:968`·`504:1562`, 5A `507:3062`, 8A `507:3480`, 11 `494:841` Body) —
 * Title 1 가운데 `<h1>` → (콘텐츠 폭) Title 3 왼쪽 `<h2>` 섹션 제목 → 콘텐츠. DOM 순서 = 읽기 순서.
 * 헤더·정렬·inert·overlay는 `AppPageShell`이 맡고, 로딩·오류 상태는 제목 없이 쓰므로 이 틀을 쓰지 않는다.
 */
export function TitledPage({ title, sectionTitle, width, children }: TitledPageProps) {
  const sectionTitleId = useId();
  const contentClassName = `${WIDTH_STYLES[width]} flex flex-col ${SECTION_GAP}`;
  return (
    <div className={PAGE_STACK}>
      <ScreenTitle size="title1" align="center" title={title} />
      {sectionTitle ? (
        <section aria-labelledby={sectionTitleId} className={contentClassName}>
          <h2 id={sectionTitleId} className={TITLE3}>
            {sectionTitle}
          </h2>
          {children}
        </section>
      ) : (
        <div className={contentClassName}>{children}</div>
      )}
    </div>
  );
}
