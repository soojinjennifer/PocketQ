import { useState, type MouseEvent } from "react";
import { CANVAS_OCCLUDER_PROPS } from "../../shared/lib/canvas/useOccluderMask";
import { LANDING_FROM_APP_HREF, assignLocation } from "../../shared/lib/navigation/landing";
import { LOGO_RADIUS_CLASS, Logo } from "../../shared/ui/logo/Logo";
import { Modal } from "../../shared/ui/modal/Modal";
import { SolveNavTabs } from "./SolveNavTabs";

interface SolveHeaderProps {
  /**
   * 떠나면 잃는 풀이 작업(사진·필기·풀이 세션)이 있는지. `true`면 로고를 눌렀을 때 바로 떠나지 않고 확인 모달을
   * 띄운다. feature 간 직접 참조를 피하려고 판정은 페이지가 조립해 넘긴다(`useHasSolveWorkInProgress`).
   */
  hasWorkInProgress: boolean;
  /** 랜딩으로 이동하는 함수. 기본은 기록을 남기는 `location.assign`(테스트에서 주입). */
  navigateToLanding?: (path: string) => void;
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
 * 로고는 랜딩(`/home.html?from=app`)으로 가는 링크다(오너 결정 D-1·D-4·D-6). 풀이 작업이 있으면
 * "홈으로 갈까요?" 확인 모달을 먼저 띄우고(초기 포커스는 "계속 풀기"), 없으면 바로 이동한다.
 */
export function SolveHeader({ hasWorkInProgress, navigateToLanding = assignLocation }: SolveHeaderProps) {
  const [isLeaveConfirmOpen, setIsLeaveConfirmOpen] = useState(false);

  const handleLogoClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    if (hasWorkInProgress) {
      setIsLeaveConfirmOpen(true);
      return;
    }
    navigateToLanding(LANDING_FROM_APP_HREF);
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
      {isLeaveConfirmOpen ? (
        <Modal
          icon="error"
          title="홈으로 갈까요?"
          description="지금 풀던 내용은 저장되지 않아요."
          actionLabel="홈으로"
          onAction={() => {
            setIsLeaveConfirmOpen(false);
            navigateToLanding(LANDING_FROM_APP_HREF);
          }}
          cancelLabel="계속 풀기"
          onCancel={() => setIsLeaveConfirmOpen(false)}
          initialFocus="cancel"
        />
      ) : null}
    </>
  );
}
