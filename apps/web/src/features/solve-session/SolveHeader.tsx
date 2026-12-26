import type { MouseEvent } from "react";
import { CANVAS_OCCLUDER_PROPS } from "../../shared/lib/canvas/useOccluderMask";
import { LANDING_FROM_APP_HREF } from "../../shared/lib/navigation/landing";
import { LOGO_RADIUS_CLASS, Logo } from "../../shared/ui/logo/Logo";
import { SolveNavTabs } from "./SolveNavTabs";

interface SolveHeaderProps {
  /** 로고를 (수정 키 없이) 눌렀을 때. 페이지가 `useLeaveSolve().requestLeave`를 넘긴다. */
  onLogoClick: () => void;
}

/** 새 탭·새 창으로 열기(보조 버튼·수정 키)는 브라우저 기본 동작에 맡긴다 — 현재 화면의 작업을 잃지 않는다. */
function isPlainLeftClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

/**
 * `/solve/pencilcanvas`, `/solve/landscape` 공통 상단부 — 좌측 상단 Logo + 중앙 상단 SolveNavTabs.
 * 두 화면에서 동일하게 반복되어 재사용 가능한 단위로 추출했다(화면 전체를 감싸지 않는다).
 * 두 wrapper 모두 캔버스 잉크 가림 영역(`CANVAS_OCCLUDER_PROPS`)으로 표시한다.
 *
 * 로고는 랜딩(`/home.html?from=app`)으로 가는 링크다(오너 결정 D-1·D-4·D-6). 이 헤더는 `ModalScope`의 배경이라
 * 팝업을 직접 그리지 않는다 — 풀이 작업이 있을 때의 확인 팝업(`LeaveSolveModal`)은 페이지가 overlay에 둔다.
 */
export function SolveHeader({ onLogoClick }: SolveHeaderProps) {
  const handleLogoClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    onLogoClick();
  };

  return (
    <>
      <div {...CANVAS_OCCLUDER_PROPS} className="absolute top-6 left-6 z-10">
        <a
          href={LANDING_FROM_APP_HREF}
          aria-label="수풀잉 홈"
          onClick={handleLogoClick}
          className={`focus-visible:ring-brand block ${LOGO_RADIUS_CLASS.small} outline-none focus-visible:ring-2 focus-visible:ring-offset-2`}
        >
          <Logo size="small" />
        </a>
      </div>
      <div {...CANVAS_OCCLUDER_PROPS} className="absolute top-6 left-1/2 z-10 -translate-x-1/2">
        <SolveNavTabs />
      </div>
    </>
  );
}
