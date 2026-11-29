import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ModalPresenceContext, type ModalPresenceRegistry } from "./modalPresence";

interface ModalScopeProps {
  /** 배경(화면 본문). 모달이 하나라도 열려 있으면 이 래퍼가 `inert`가 된다. */
  children: ReactNode;
  /** 모달 자리. 배경 래퍼 밖 형제로 렌더된다 — 모달은 반드시 여기에 둔다. */
  overlay: ReactNode;
}

/** 모달이 열린 순간의 포커스 위치. `null`이면 기억할 것이 없는 상태다. */
interface OpenerSnapshot {
  element: Element | null;
}

/** 개발 모드 경고 — 배경 안에서 열린 모달은 자기 자신이 `inert`에 갇힌다. */
function warnIfInsideBackground(background: HTMLElement | null, element: HTMLElement) {
  if (!import.meta.env.DEV || background === null || !background.contains(element)) return;
  console.error(
    "ModalScope: 모달이 배경(children) 안에서 열렸습니다. 모달은 overlay에 두어야 배경 inert에 갇히지 않습니다.",
  );
}

function canRestoreFocus(element: Element | null): element is HTMLElement {
  return (
    element instanceof HTMLElement &&
    element !== document.body &&
    element.isConnected &&
    element.closest("[inert]") === null
  );
}

/**
 * 풀이 화면처럼 모달 열림 조건이 여러 갈래인 화면에서 배경 `inert`를 자동으로 거는 틀(N-5, C안).
 *
 * - `overlay` 안의 `Modal`·`PanelDialog`가 마운트되면 `useModalPresence`로 등록되고, 열린 수가 1 이상인
 *   동안 배경 래퍼에 `inert`를 건다. 미리보기를 기다리며 아무것도 그리지 않는 모달(`SubscriptionRequiredModal`
 *   3초 대기)은 등록되지 않아 배경이 막히지 않는다.
 * - 배경 래퍼 div는 열림과 무관하게 항상 같은 자리에 렌더되고 클래스가 없다 — 열고 닫을 때 캔버스가 다시
 *   마운트되거나 레이아웃이 바뀌지 않는다(절대 위치 자식의 기준은 여전히 페이지 루트다).
 * - 0→1이 될 때 `document.activeElement`를 기억했다가 0이 되면 그 요소로 포커스를 돌린다. 요소가 body이거나
 *   문서에서 빠졌거나 여전히 `inert` 안이면 아무것도 하지 않는다. 같은 커밋에서 모달이 바뀌면(닫힘+열림)
 *   `inert`가 풀리지 않고 포커스 복귀도 없다.
 * - 개발 모드에서는 배경 안에서 등록된 모달을 `console.error`로 알린다(그 모달 자신이 `inert`에 갇힌다).
 */
export function ModalScope({ children, overlay }: ModalScopeProps) {
  const [openCount, setOpenCount] = useState(0);
  const countRef = useRef(0);
  const openerRef = useRef<OpenerSnapshot | null>(null);
  const backgroundRef = useRef<HTMLDivElement | null>(null);
  // 첫 마운트에는 자식 layout effect(등록)가 배경 ref 연결보다 먼저 돌아서, 연결 시점에 다시 검사한다.
  const registeredRef = useRef(new Set<HTMLElement>());

  const registry = useMemo<ModalPresenceRegistry>(
    () => ({
      register(element) {
        registeredRef.current.add(element);
        warnIfInsideBackground(backgroundRef.current, element);
        // 같은 커밋에서 닫힘 뒤 열림이 이어지면 아직 복귀 전인 opener를 그대로 둔다.
        if (countRef.current === 0 && openerRef.current === null) {
          openerRef.current = { element: document.activeElement };
        }
        countRef.current += 1;
        setOpenCount(countRef.current);

        let released = false;
        return () => {
          if (released) return;
          released = true;
          registeredRef.current.delete(element);
          countRef.current -= 1;
          setOpenCount(countRef.current);
        };
      },
    }),
    [],
  );

  const setBackground = useCallback((node: HTMLDivElement | null) => {
    backgroundRef.current = node;
    if (node === null) return;
    for (const element of registeredRef.current) warnIfInsideBackground(node, element);
  }, []);

  useEffect(() => {
    if (openCount !== 0) return;
    const snapshot = openerRef.current;
    if (snapshot === null) return;
    openerRef.current = null;
    if (canRestoreFocus(snapshot.element)) snapshot.element.focus();
  }, [openCount]);

  return (
    <ModalPresenceContext.Provider value={registry}>
      <div ref={setBackground} inert={openCount > 0}>
        {children}
      </div>
      {overlay}
    </ModalPresenceContext.Provider>
  );
}
