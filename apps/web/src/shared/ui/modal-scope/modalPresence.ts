import { createContext, useContext, useLayoutEffect, type RefObject } from "react";

/** `ModalScope`가 내려주는 등록 창구. 등록 함수는 해제 함수를 돌려준다. */
export interface ModalPresenceRegistry {
  register: (element: HTMLElement) => () => void;
}

/**
 * 열린 모달을 가장 가까운 `ModalScope`에 알리는 컨텍스트. 기본값 `null` — `ModalScope` 밖에서는
 * `useModalPresence`가 아무것도 하지 않는다(다른 화면의 기존 `inert` 방식은 그대로다).
 */
export const ModalPresenceContext = createContext<ModalPresenceRegistry | null>(null);

/**
 * 모달 오버레이 요소가 마운트돼 있는 동안 가장 가까운 `ModalScope`에 등록한다(N-5).
 * `useLayoutEffect`라 같은 커밋 안에서 배경 `inert`가 걸려, 화면에 그려지기 전에 배경이 막힌다.
 * `Modal`·`PanelDialog`가 오버레이 div ref로 호출한다.
 */
export function useModalPresence(elementRef: RefObject<HTMLElement | null>): void {
  const registry = useContext(ModalPresenceContext);

  useLayoutEffect(() => {
    const element = elementRef.current;
    if (registry === null || element === null) return;
    return registry.register(element);
  }, [registry, elementRef]);
}
