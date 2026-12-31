import { useEffect, useId, useRef } from "react";
import { Button } from "../../shared/ui/button/Button";
import { PanelCard } from "../../shared/ui/card/PanelCard";
import { InlineAlert } from "../../shared/ui/inline-alert/InlineAlert";
import { HEADLINE, SUBHEADLINE } from "../../shared/ui/page-shell/layoutStyles";
import { SCREEN_DESCRIPTION_STYLE } from "../../shared/ui/screen-title/ScreenTitle";
import type { GuardianIdentityState } from "./useGuardianIdentity";

const FAILURE_COPY: Record<Extract<GuardianIdentityState, { kind: "failed" }>["reason"], string> = {
  failed: "본인확인을 마치지 못했어요. 다시 시도해 주세요.",
  notAdult: "만 19세 이상 보호자만 동의할 수 있어요.",
  // Figma 없음(임시) — 다른 사람 명의로 인증했거나 학생이 이름을 잘못 적은 경우.
  nameMismatch: "본인확인한 이름이 학생이 적은 보호자 이름과 달라요. 보호자 본인 명의로 다시 확인하거나, 학생에게 이름을 고쳐 다시 요청해 달라고 해 주세요.",
  unavailable: "지금은 본인확인을 할 수 없어요. 잠시 후 다시 시도해 주세요.",
  // Figma 없음(임시) — 동의 1건당 하루 5번.
  limited: "오늘은 본인확인을 더 할 수 없어요. 내일 다시 시도해 주세요.",
};

interface GuardianIdentityCardProps {
  state: GuardianIdentityState;
  onStart: () => void;
}

/**
 * 보호자 본인확인 카드(Figma BILL-6A-ID-1~5 `628:1808` 등, 충전 L4-6·L4-8) — 결제 조건과 동의 카드 사이. 확인 전에는 안내 + 버튼,
 * 확인하면 완료 줄. 만 19세 미만(ID-4)·하루 횟수 초과면 버튼이 없다. 확인이 끝나면 버튼이 사라지므로 초점을 제목으로 옮긴다.
 */
export function GuardianIdentityCard({ state, onStart }: GuardianIdentityCardProps) {
  const titleId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const previousKindRef = useRef(state.kind);
  const failure = state.kind === "failed" ? state.reason : null;
  const canStart = state.kind !== "verified" && failure !== "notAdult" && failure !== "limited";

  useEffect(() => {
    const previous = previousKindRef.current;
    previousKindRef.current = state.kind;
    if (previous === "running" && !canStart) titleRef.current?.focus();
  }, [canStart, state.kind]);

  return (
    <PanelCard variant="form" as="section" aria-labelledby={titleId}>
      <h2 id={titleId} ref={titleRef} tabIndex={-1} className={HEADLINE}>
        보호자 본인확인
      </h2>
      {state.kind === "verified" ? (
        <p role="status" className={`text-label-primary flex items-center gap-2 ${SUBHEADLINE}`}>
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            className="h-6 w-6 shrink-0 fill-none stroke-current"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="12" cy="12" r="9" />
            <polyline points="8.5 12 11 14.5 15.5 10" />
          </svg>
          본인확인을 마쳤어요
        </p>
      ) : (
        <>
          <p className={`${SCREEN_DESCRIPTION_STYLE} break-keep`}>
            동의하려면 보호자 본인확인이 필요해요. 휴대폰이나 간편인증으로 확인해요. 이름은 학생이 적은 보호자 이름과 같은지 비교만 하고, 이름·전화번호는 저장하지 않아요.
          </p>
          <InlineAlert message={failure ? FAILURE_COPY[failure] : null} />
          {canStart ? (
            <Button variant="primary" disabled={state.kind === "running"} onClick={onStart}>
              {failure ? "다시 시도" : "본인확인하기"}
            </Button>
          ) : null}
        </>
      )}
    </PanelCard>
  );
}
