import { useState } from "react";
import { LANDING_FROM_APP_HREF, assignLocation } from "../../shared/lib/navigation/landing";

export interface LeaveSolve {
  /** 확인 팝업(`LeaveSolveModal`)을 띄워야 하는지. */
  isConfirmOpen: boolean;
  /** 로고를 눌렀을 때 — 작업이 있으면 확인 팝업을 열고, 없으면 바로 랜딩으로 간다. */
  requestLeave: () => void;
  /** "홈으로" — 팝업을 닫고 랜딩으로 간다. */
  leave: () => void;
  /** "계속 풀기" — 팝업만 닫는다. */
  stay: () => void;
}

/**
 * 풀이 화면에서 랜딩으로 나가는 흐름. `hasWorkInProgress`는 떠나면 잃는 풀이 작업(사진·필기·풀이 세션)이 있는지로,
 * feature 간 직접 참조를 피하려고 페이지가 `useHasSolveWorkInProgress`로 판정해 넘긴다.
 */
export function useLeaveSolve(
  hasWorkInProgress: boolean,
  /** 랜딩으로 이동하는 함수. 기본은 기록을 남기는 `location.assign`(테스트에서 주입). */
  navigateToLanding: (path: string) => void = assignLocation,
): LeaveSolve {
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);

  return {
    isConfirmOpen,
    requestLeave: () => {
      if (hasWorkInProgress) {
        setIsConfirmOpen(true);
        return;
      }
      navigateToLanding(LANDING_FROM_APP_HREF);
    },
    leave: () => {
      setIsConfirmOpen(false);
      navigateToLanding(LANDING_FROM_APP_HREF);
    },
    stay: () => setIsConfirmOpen(false),
  };
}
