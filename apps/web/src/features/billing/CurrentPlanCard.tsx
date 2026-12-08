import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../../shared/ui/button/Button";
import { PanelCard } from "../../shared/ui/card/PanelCard";
import { InfoRows, type InfoRowItem } from "../../shared/ui/info-row/InfoRows";
import { InlineAlert } from "../../shared/ui/inline-alert/InlineAlert";
import { HEADLINE, PILL_TOUCH } from "../../shared/ui/page-shell/layoutStyles";
import { CheckoutConsentList } from "./CheckoutConsentList";
import { EMPTY_CHECKOUT_CONSENT, isCheckoutConsentComplete } from "./checkoutConsent";
import type {
  ManageButton,
  ManageButtonId,
  ManageFocusTarget,
  ManageGuardianNotice,
  ManageNotice,
} from "./deriveManageView";
import { ManageNoticeBox } from "./ManageNoticeBox";

interface CurrentPlanCardProps {
  rows: readonly InfoRowItem[];
  notice: ManageNotice | null;
  /** 보호자 동의 안내(미성년 Apple 구독자, 3A W4) — Apple 안내 상자 위에 따로 그린다(design §5.2). */
  guardianNotice?: ManageGuardianNotice | null;
  buttons: readonly ManageButton[];
  busy: Partial<Record<ManageButtonId, boolean>>;
  onButton: (id: ManageButtonId) => void;
  /** 카드 아래 오류 문구(서버 문구, InlineAlert). */
  error: string | null;
  /** past_due 재결제에 동의 두 개가 다시 필요한지(서버 400 consentRequired). */
  retryConsentRequired: boolean;
  /**
   * 모달이 닫히거나 상태가 바뀐 뒤 초점을 돌려줄 버튼(또는 카드 제목 `planTitle`). 대상이 그려지면 초점을 주고 `onFocused`를 부른다.
   */
  focusTarget: ManageFocusTarget | null;
  onFocused: () => void;
  /**
   * 넘기면 모든 버튼을 보이되 비활성으로 그리고, 이 문구(sr-only)를 `aria-describedby`로 이유로 알린다.
   * 구독 결제 화면(BILL-3A/3B) 구독 전 사용자용(Q-8). 없으면 기존 8A 동작 그대로.
   */
  disabledReason?: string;
}

/** 버튼 묶음(Figma 8A `justify-end gap space/12`). DOM 순서 = Figma 왼→오. */
const BUTTON_ROW_END = "flex flex-wrap justify-end gap-3";

/**
 * BILL-8A/8B/8D Plan Card(`507:3492`·`491:414`·`491:502`) — `<h3>` "현재 플랜" + InfoRows + (보호자 안내) + (안내 상자) + 버튼 행.
 * 버튼은 서버 `actions`로 정해진 목록만 그린다. 요청 중인 버튼은 `disabled` + `aria-busy`(중복 호출은 훅 ref 가드가 막는다)이고,
 * `busyLabel`이 있으면 라벨을 바꿔 오래 걸리는 대기(최대 120초)를 보여 준다(3-2 D-3).
 * 구독 결제 화면(BILL-3A/3B `501:7931`)도 `SubscribePlanCard`가 이 카드를 `disabledReason`과 함께 재사용한다.
 */
export function CurrentPlanCard({
  rows,
  notice,
  guardianNotice = null,
  buttons,
  busy,
  onButton,
  error,
  retryConsentRequired,
  focusTarget,
  onFocused,
  disabledReason,
}: CurrentPlanCardProps) {
  const titleId = useId();
  const hintId = useId();
  const disabledReasonId = useId();
  const buttonRefs = useRef(new Map<ManageButtonId, HTMLButtonElement>());
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [consent, setConsent] = useState(EMPTY_CHECKOUT_CONSENT);
  const consentReady = !retryConsentRequired || isCheckoutConsentComplete(consent);
  const showConsent = retryConsentRequired && buttons.some((button) => button.id === "retry");

  useEffect(() => {
    if (!focusTarget) return;
    const target = focusTarget === "planTitle" ? titleRef.current : buttonRefs.current.get(focusTarget);
    if (!target) return;
    target.focus();
    onFocused();
  }, [focusTarget, buttons, onFocused]);

  return (
    <PanelCard variant="form" as="section" aria-labelledby={titleId}>
      {/* tabIndex=-1: 돌려줄 버튼이 없을 때의 프로그램 초점 대상(탭 순서에는 들어가지 않는다). */}
      <h3 id={titleId} ref={titleRef} tabIndex={-1} className={HEADLINE}>
        현재 플랜
      </h3>
      <InfoRows rows={rows} />
      {guardianNotice ? <ManageNoticeBox notice={guardianNotice} /> : null}
      {notice ? <ManageNoticeBox notice={notice} /> : null}
      {showConsent ? (
        <CheckoutConsentList
          value={consent}
          onChange={setConsent}
          disabled={busy.retry === true}
          hintId={hintId}
        />
      ) : null}
      <InlineAlert message={error} />
      {disabledReason && buttons.length > 0 ? (
        <p id={disabledReasonId} className="sr-only">
          {disabledReason}
        </p>
      ) : null}
      {buttons.length > 0 ? (
        <div className={BUTTON_ROW_END}>
          {buttons.map((button) => {
            const isBusy = busy[button.id] === true;
            const blockedByConsent = button.id === "retry" && !consentReady;
            return (
              <Button
                key={button.id}
                ref={(node) => {
                  if (node) buttonRefs.current.set(button.id, node);
                  else buttonRefs.current.delete(button.id);
                }}
                variant={button.variant}
                className={PILL_TOUCH}
                disabled={disabledReason !== undefined || isBusy || blockedByConsent}
                aria-busy={isBusy || undefined}
                aria-describedby={
                  disabledReason !== undefined ? disabledReasonId : blockedByConsent ? hintId : undefined
                }
                onClick={() => onButton(button.id)}
              >
                {isBusy && button.busyLabel ? button.busyLabel : button.label}
              </Button>
            );
          })}
        </div>
      ) : null}
    </PanelCard>
  );
}
