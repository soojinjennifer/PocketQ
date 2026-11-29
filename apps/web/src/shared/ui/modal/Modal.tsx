import { useEffect, useId, useRef, type ReactNode } from "react";
import emailIcon from "../../../assets/icons/email.svg";
import { useModalPresence } from "../modal-scope/modalPresence";

type ModalIcon = "check" | "email" | "error" | "warning";

/** 2버튼 레이아웃에서 취소 버튼 글자 톤. */
type ModalCancelTone = "muted" | "action";

interface ModalProps {
  /** `content`가 제공되면 아이콘 원은 렌더링되지 않으므로 이 경우 생략할 수 있다. */
  icon?: ModalIcon;
  title: string;
  /** `content`가 제공되면 무시된다(둘 중 하나만 사용). */
  description?: string;
  /** 제공되면 아이콘 원 + `description` 대신 이 콘텐츠를 제목 아래에 렌더링한다(예: 인식된 문제
   *  미리보기 카드). `RecognizedProblemPopup` 전용으로 추가된 슬롯 — 기존 icon/description
   *  사용처는 이 prop을 전달하지 않으므로 동작이 그대로 유지된다. */
  content?: ReactNode;
  /** `true`면 카드 폭을 `w-[690px]`(최대 `calc(100%-3rem)`)로 넓히고 이너 링 그림자를 추가한다.
   *  기본값 `false` — 기존 8곳 이상의 사용처는 이 prop을 전달하지 않아 기존 `w-[342px]` 레이아웃과
   *  그림자가 픽셀 단위로 그대로 유지된다. */
  wide?: boolean;
  actionLabel: string;
  onAction: () => void;
  /** 취소 버튼 라벨. `onCancel`과 함께 제공될 때만 2버튼(확인/취소) 레이아웃으로 전환된다. */
  cancelLabel?: string;
  /** 취소 버튼 클릭 핸들러. `cancelLabel`과 함께 제공될 때만 2버튼(확인/취소) 레이아웃으로 전환된다. */
  onCancel?: () => void;
  /**
   * 마운트 시 포커스를 줄 버튼. 기본값 `"action"`은 기존 동작(주 액션)을 그대로 유지한다.
   * 되돌릴 수 없는 동작을 확인하는 팝업(예: 미성년자 계정 삭제)은 Enter 한 번에 실행되지 않도록
   * `"cancel"`을 넘긴다(WAI-ARIA APG, `docs/SIGNUP_CONSENT_DESIGN.md` §5 P1). 2버튼 레이아웃이 아니면
   * 취소 버튼이 없으므로 `"action"`과 같게 동작한다.
   */
  initialFocus?: "action" | "cancel";
  /**
   * 2버튼 레이아웃의 취소 버튼 글자색. 기본값 `"muted"`는 기존 톤(`text-modal-subtitle`)을 그대로 유지한다(기존 사용처 DOM 불변).
   * `"action"`은 Figma `Popup Type=결제`(`510:949`·`513:913`)처럼 두 버튼을 모두 `text-brand-deep`으로 그린다(결제 Phase 3 DN-2).
   * 단일 버튼 레이아웃에서는 무시된다.
   */
  cancelTone?: ModalCancelTone;
}

const ICON_BACKGROUND: Record<ModalIcon, string> = {
  check: "bg-brand",
  email: "bg-brand",
  error: "bg-accent-orange",
  warning: "bg-brand",
};

const CANCEL_TONE_STYLE: Record<ModalCancelTone, string> = {
  muted: "text-modal-subtitle",
  action: "text-brand-deep",
};

/**
 * Figma `Popup` 컴포넌트(node `97:363`/`97:377`/`98:203`) 실측 스타일.
 * 로그인/회원가입 등 여러 화면에서 재사용하는 범용 알림 팝업이다.
 * 콘텐츠는 모두 props로 주입하며, 하단 버튼 클릭만이 유일한 닫기/진행 경로다.
 *
 * `cancelLabel`/`onCancel`을 모두 전달하면 확인/취소 2버튼 레이아웃으로 렌더링된다
 * (Figma 대응 없는 임시 조치, `docs/COMPONENT_MAP.md` 참고). 둘 중 하나라도 없으면
 * 기존과 동일한 단일 버튼 레이아웃을 유지한다.
 *
 * 접근성: `icon="error"`는 스크린리더에 즉시 통지되어야 하는 오류 상황이므로
 * `role="alertdialog"` + `aria-live="assertive"`를 사용한다. `icon="warning"`(Figma `504:2664`, brand 원 + 흰 "!")은
 * 사용자 확인이 필요한 대화상자(구독 해지 확인·카드 변경 실패)라 `role="alertdialog"`만 쓰고 `aria-live`는 붙이지 않는다.
 * 그 외(check/email)는 일반 `role="dialog"`를 사용한다.
 * 배경 초점 차단은 Modal이 아니라 화면 틀이 맡는다 — 열린 동안 `AppPageShell inert`로 헤더·본문을 막거나, 풀이 화면처럼
 * `ModalScope` 안이면 오버레이가 `useModalPresence`로 등록돼 배경 래퍼가 자동으로 `inert`가 된다(N-5, `ModalScope` 밖이면 no-op).
 * 대화상자의 접근 가능한 이름은 제목(`h2`)을
 * `aria-labelledby`로 연결하고, `content` 슬롯이 없고 `description`이 비어 있지 않을 때만 설명 문단을
 * `aria-describedby`로 연결한다(id는 `useId`로 인스턴스마다 다르다). 마운트 시 하단 주 액션(확인) 버튼으로 포커스를 이동시켜
 * 키보드/스크린리더 사용자가 즉시 다음 동작을 취할 수 있게 한다(`initialFocus="cancel"`이면 취소 버튼).
 * 제목·설명에는 `break-keep`을 걸어 한글이 어절 중간에서 줄바꿈되지 않게 한다. 설명은 `whitespace-pre-line`이라 `\n`이 있으면
 * 그 자리에서 줄을 바꾼다(Figma 결제 팝업 8C·8F 고정 2줄). 기존 사용처 문구에는 `\n`이 없어 화면 변화가 없다.
 */
export function Modal({
  icon,
  title,
  description,
  content,
  wide = false,
  actionLabel,
  onAction,
  cancelLabel,
  onCancel,
  initialFocus = "action",
  cancelTone = "muted",
}: ModalProps) {
  const actionButtonRef = useRef<HTMLButtonElement>(null);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  useModalPresence(overlayRef);
  const isError = icon === "error";
  const isAlert = isError || icon === "warning";
  const hasCancel = cancelLabel !== undefined && onCancel !== undefined;
  const titleId = useId();
  const descriptionId = useId();
  // 설명 문단은 `content ?? <p>`로 렌더된다 — content가 null/undefined일 때만 p가 있다. describedby도 같은 조건을
  // 써서(`content={false}`·`content=""`처럼 falsy지만 nullish가 아닌 값이면 p가 없다) 없는 id를 가리키지 않게 한다.
  const rendersDescription = content === undefined || content === null;
  const hasDescription = rendersDescription && description !== undefined && description.trim() !== "";

  useEffect(() => {
    const target = initialFocus === "cancel" ? (cancelButtonRef.current ?? actionButtonRef.current) : actionButtonRef.current;
    target?.focus();
    // 마운트 시 1회만 포커스를 옮긴다(이후 prop 변경으로 사용자의 포커스를 빼앗지 않는다).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    // 화면 전체 오버레이는 `inset-0` 대신 `h-dvh` — iOS Safari 큰 뷰포트 문제(frontend.md §3-6, 결제 Phase 2 디자인 검토).
    <div ref={overlayRef} className="fixed inset-x-0 top-0 z-50 flex h-dvh items-center justify-center bg-black/40">
      <div
        role={isAlert ? "alertdialog" : "dialog"}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={hasDescription ? descriptionId : undefined}
        aria-live={isError ? "assertive" : undefined}
        className={
          wide
            ? "bg-bg-canvas border-modal-border w-[690px] max-w-[calc(100%-3rem)] overflow-hidden rounded-[28px] border shadow-[0px_6px_0px_0px_rgba(35,43,56,0.22),0px_18px_32px_0px_rgba(35,43,56,0.21),0px_34px_56px_0px_rgba(35,43,56,0.11),inset_0px_2px_0px_1px_rgba(255,255,255,0.9),inset_0px_-2px_0px_1px_rgba(35,43,56,0.07)]"
            : "bg-bg-canvas border-modal-border w-[342px] overflow-hidden rounded-[28px] border shadow-[0px_6px_0px_0px_rgba(35,43,56,0.22),0px_18px_32px_0px_rgba(35,43,56,0.21),0px_34px_56px_0px_rgba(35,43,56,0.11)]"
        }
      >
        <div className="flex flex-col items-center gap-3 px-6 pt-8 pb-6">
          {content ? null : (
            <div
              className={`flex size-14 items-center justify-center rounded-full shadow-[0px_3px_0px_rgba(35,43,56,0.21),0px_8px_8px_rgba(35,43,56,0.14),0px_20px_17px_rgba(35,43,56,0.08)] ${icon === undefined ? "bg-brand" : ICON_BACKGROUND[icon]}`}
            >
              {icon === "check" ? (
                <span className="text-2xl font-bold text-white">✓</span>
              ) : icon === "error" || icon === "warning" ? (
                <span className="text-2xl font-bold text-white">!</span>
              ) : (
                <img src={emailIcon} className="size-[19px]" alt="" />
              )}
            </div>
          )}
          <h2 id={titleId} className="text-label-primary text-center text-[19px] font-bold break-keep">{title}</h2>
          {content ?? (
            <p id={hasDescription ? descriptionId : undefined} className="text-modal-subtitle text-center text-sm break-keep whitespace-pre-line">
              {description}
            </p>
          )}
        </div>
        <div className="bg-modal-divider h-px" />
        {hasCancel ? (
          <div className="flex">
            <button
              ref={actionButtonRef}
              type="button"
              onClick={onAction}
              className="text-brand-deep outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 flex-1 py-[15px] text-center text-[17px] font-semibold"
            >
              {actionLabel}
            </button>
            <div className="bg-modal-divider w-px self-stretch" />
            <button
              ref={cancelButtonRef}
              type="button"
              onClick={onCancel}
              className={`${CANCEL_TONE_STYLE[cancelTone]} outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 flex-1 py-[15px] text-center text-[17px] font-semibold`}
            >
              {cancelLabel}
            </button>
          </div>
        ) : (
          <button
            ref={actionButtonRef}
            type="button"
            onClick={onAction}
            className="text-brand-deep outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 w-full py-[15px] text-center text-[17px] font-semibold"
          >
            {actionLabel}
          </button>
        )}
      </div>
    </div>
  );
}
