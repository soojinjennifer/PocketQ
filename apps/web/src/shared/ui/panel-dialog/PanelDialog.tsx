import { useEffect, useId, useRef, type ReactNode } from "react";
import { PanelCard } from "../card/PanelCard";
import { FOCUS_RING } from "../focus/focusRing";
import { useModalPresence } from "../modal-scope/modalPresence";
import { FLOW_CARD } from "../page-shell/layoutStyles";

interface PanelDialogProps {
  /** 머리 행의 `<h2>` 제목 — 대화상자 이름(`aria-labelledby`)이 된다. */
  title: string;
  /**
   * 제목 id. 안쪽 라디오 그룹 등이 같은 제목을 `aria-labelledby`로 써야 할 때만 넘긴다. 없으면 자동 id.
   */
  titleId?: string;
  /** 설명 문단 id(`aria-describedby`). */
  describedBy?: string;
  /**
   * X(닫기)·Escape. 배경 클릭으로는 닫지 않는다. 없으면 X·Escape가 없는 팝업(보호자 동의 대기 5B `507:3128`·결제 처리 중 7A
   * `504:2654`) — 나갈 길은 카드 안 버튼이 맡는다.
   */
  onClose?: () => void;
  /** 저장 중처럼 닫으면 안 될 때 — X 비활성, Escape 무시. */
  closeDisabled?: boolean;
  /** 제목·설명 정렬. 기본 `"start"`(기존 DOM 그대로), `"center"`는 결제 처리 중(7A) 가운데 카드(카드 글자 가운데). */
  align?: "start" | "center";
  /** 제목 위 장식 그림(7A 로고 76, 스크린리더에서 숨김). `align="center"`면 가운데. */
  media?: ReactNode;
  /**
   * `onClose`가 없을 때 첫 포커스 위치. 기본 `"firstButton"`(카드 안 첫 활성 버튼).
   * `"heading"`은 내용이 길어 카드가 스크롤되는 팝업용 — 화면 밖 맨 아래 버튼 대신 제목에 포커스한다(WCAG 2.4.11).
   */
  initialFocus?: "firstButton" | "heading";
  children: ReactNode;
}

/**
 * 화면 위 가운데 패널 팝업 틀 — 오버레이 + `PanelCard form`(560px) + 머리 행(Title 2 `<h2>` + 44px X).
 * 결제 유도 팝업(Figma `501:7694`)·연령 확인 팝업(`517:1209`)이 공유한다.
 *
 * 접근성: `role="dialog"` + `aria-modal` + 제목 `aria-labelledby`, 마운트 시 X에 포커스(덜 파괴적인 쪽), Escape로 닫는다.
 * `onClose`가 없으면 X·Escape 없음 — 마운트 시 카드 안 첫 활성 버튼에, 없으면 카드 자체(`tabIndex=-1`)에 포커스.
 * 배경 `inert`: `ModalScope` 안이면 오버레이가 `useModalPresence`로 등록돼 배경 래퍼가 자동으로 `inert`가 된다(N-5).
 * `ModalScope` 밖에서는 no-op — 그 화면은 기존처럼 페이지 틀의 `inert` prop을 쓴다.
 */
export function PanelDialog({
  title,
  titleId,
  describedBy,
  onClose,
  closeDisabled = false,
  align = "start",
  media,
  initialFocus = "firstButton",
  children,
}: PanelDialogProps) {
  const autoTitleId = useId();
  const headingId = titleId ?? autoTitleId;
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  useModalPresence(overlayRef);

  const closable = onClose !== undefined;

  useEffect(() => {
    if (closeButtonRef.current) {
      closeButtonRef.current.focus();
      return;
    }
    const card = overlayRef.current?.querySelector<HTMLElement>('[role="dialog"]');
    const heading =
      initialFocus === "heading" ? card?.querySelector<HTMLElement>(`[id="${headingId}"]`) : null;
    if (heading) {
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
      return;
    }
    const firstEnabled = card?.querySelector<HTMLButtonElement>("button:not(:disabled)");
    // 카드 아래쪽 버튼에 포커스해도 카드가 맨 아래로 스크롤된 채 열리지 않게 한다(NOTICE-1 사후 검수).
    (firstEnabled ?? card)?.focus({ preventScroll: true });
  }, [headingId, initialFocus]);

  useEffect(() => {
    if (closeDisabled || !onClose) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [closeDisabled, onClose]);

  return (
    // 화면 전체 오버레이는 `inset-0` 대신 `h-dvh`(frontend.md §3-6) — `Modal`과 같은 오버레이 패턴.
    <div ref={overlayRef} className="fixed inset-x-0 top-0 z-50 flex h-dvh items-center justify-center bg-black/40 px-4">
      <PanelCard
        variant="form"
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        aria-describedby={describedBy}
        tabIndex={closable ? undefined : -1}
        className={[
          FLOW_CARD,
          "max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain",
          closable ? null : "outline-none",
          align === "center" ? "text-center" : null,
        ]
          .filter(Boolean)
          .join(" ")}
      >
        {media ? (
          <div aria-hidden="true" className={align === "center" ? "flex justify-center" : "flex"}>
            {media}
          </div>
        ) : null}
        <div className="flex items-center gap-2">
          <h2 id={headingId} className="text-label-primary flex-1 text-[22px] leading-[28px] font-bold break-keep">
            {title}
          </h2>
          {closable ? (
            <button
              ref={closeButtonRef}
              type="button"
              aria-label="닫기"
              onClick={onClose}
              disabled={closeDisabled}
              className={`text-icon-default flex size-11 shrink-0 items-center justify-center ${FOCUS_RING}`}
            >
              <span aria-hidden="true" className="text-[15px] leading-[20px] font-[590]">
                ✕
              </span>
            </button>
          ) : null}
        </div>
        {children}
      </PanelCard>
    </div>
  );
}
