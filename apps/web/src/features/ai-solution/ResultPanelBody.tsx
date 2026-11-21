import type { ReactNode } from "react";

/** 결과 본문(default)은 헤더 아래라 위 여백이 없고, 로딩/스트리밍 중 본문(loading)은 헤더 없이 사방 여백이다. */
const PADDING_CLASS = {
  default: "px-5 pb-5",
  loading: "p-5",
} as const;

interface ResultPanelBodyProps {
  children: ReactNode;
  /** 기본 `default`(`px-5 pb-5`). 헤더 없이 셸을 바로 채우는 로딩 본문은 `loading`(`p-5`). */
  padding?: keyof typeof PADDING_CLASS;
}

/**
 * Result Panel 본문 스크롤 영역(`docs/COMPONENT_MAP.md` Result Panel) — `ResultPanel`, `SolveLandscapePage`의
 * 진단 결과 본문·로딩 본문이 같은 클래스를 3번 반복하던 것을 묶었다(`.claude/rules/frontend.md` §2).
 *
 * `overflow-y-auto`만 두면 브라우저가 overflow-x도 auto로 계산해, 넓은 자식(긴 수식 등) 하나가 본문 전체를
 * 가로로 밀어 줄 앞부분이 잘린다. 그래서 가로는 `overflow-x-hidden`으로 막고, 긴 단어는 `wrap-break-word`로
 * 줄바꿈한다. 긴 블록 수식 자체의 가로 스크롤은 `shared/lib/katex/renderMathText` 래퍼가 맡는다(2026-11-19).
 */
export function ResultPanelBody({ children, padding = "default" }: ResultPanelBodyProps) {
  return (
    <div
      className={`flex flex-1 flex-col gap-3 overflow-y-auto overflow-x-hidden wrap-break-word ${PADDING_CLASS[padding]} touch-pan-y`}
      aria-live="polite"
    >
      {children}
    </div>
  );
}
