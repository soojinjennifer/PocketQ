import { useRef, type MouseEvent, type PointerEvent } from "react";

export type SwipeDirection = "next" | "prev";

interface Options {
  /** 왼쪽으로 밀면 `next`, 오른쪽으로 밀면 `prev`. */
  onSwipe: (direction: SwipeDirection) => void;
  /** 가로로 이만큼(px) 넘게, 그리고 세로보다 더 많이 움직여야 넘김으로 본다. */
  threshold?: number;
}

interface SwipeStart {
  pointerId: number;
  x: number;
  y: number;
}

export interface HorizontalSwipeHandlers {
  onPointerDown: (event: PointerEvent<HTMLElement>) => void;
  onPointerUp: (event: PointerEvent<HTMLElement>) => void;
  onPointerCancel: () => void;
  onClickCapture: (event: MouseEvent<HTMLElement>) => void;
}

/**
 * 가로 넘김(터치 플리킹·마우스/펜 끌기) 감지. 포인터 이벤트만 쓰고 이동 중 화면을 따라 움직이지는 않는다.
 * 세로 스크롤을 막지 않도록 호출하는 쪽 요소에 `touch-pan-y`를 둔다. 넘김 직후 이어지는 클릭 한 번은 삼킨다
 * (끌기를 마친 자리의 버튼·영상이 눌리지 않게).
 */
export function useHorizontalSwipe({ onSwipe, threshold = 48 }: Options): HorizontalSwipeHandlers {
  const start = useRef<SwipeStart | null>(null);
  const suppressClick = useRef(false);

  return {
    onPointerDown: (event) => {
      if (event.pointerType === "mouse" && event.button !== 0) {
        start.current = null;
        return;
      }
      suppressClick.current = false;
      start.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    },
    onPointerUp: (event) => {
      const origin = start.current;
      start.current = null;
      if (!origin || origin.pointerId !== event.pointerId) {
        return;
      }
      // 마우스로 글을 끌어 선택한 경우는 넘김이 아니다.
      if (event.pointerType === "mouse" && (window.getSelection()?.toString() ?? "") !== "") {
        return;
      }
      const dx = event.clientX - origin.x;
      const dy = event.clientY - origin.y;
      if (Math.abs(dx) >= threshold && Math.abs(dx) > Math.abs(dy)) {
        suppressClick.current = true;
        onSwipe(dx < 0 ? "next" : "prev");
      }
    },
    onPointerCancel: () => {
      start.current = null;
    },
    onClickCapture: (event) => {
      if (suppressClick.current) {
        suppressClick.current = false;
        event.stopPropagation();
        event.preventDefault();
      }
    },
  };
}
