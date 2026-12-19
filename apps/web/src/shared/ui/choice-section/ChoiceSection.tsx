import type { ReactNode, Ref } from "react";
import { Button } from "../button/Button";
import { FOOTNOTE, HEADLINE, PILL_TOUCH } from "../page-shell/layoutStyles";

interface ChoiceSectionProps {
  title: string;
  /** 제목 아래 Footnote 줄(설명·효과). */
  lines: readonly string[];
  /** 제목 옆 상태 표시(예: `Badge` "동의함"). 없으면 기존 DOM 그대로. */
  status?: ReactNode;
  /** 버튼 라벨. `action`을 넘기면 무시한다. */
  actionLabel?: string;
  onSelect?: () => void;
  /** 요청 중 — 버튼 `disabled` + `aria-busy`. */
  busy?: boolean;
  /** 이 섹션의 버튼만 `disabled`(다른 섹션 요청 중). `aria-busy`는 붙이지 않는다. */
  disabled?: boolean;
  /** 버튼 대신 둘 요소(예: 텍스트 링크 "동의하러 가기"). */
  action?: ReactNode;
  /** 제목 ref — 주면 제목이 프로그램 초점 대상(`tabIndex=-1`)이 된다(동작 뒤 버튼이 사라질 때 초점 복귀용). */
  headingRef?: Ref<HTMLHeadingElement>;
  /** 버튼 ref — 실패 뒤 같은 버튼으로 초점을 되돌릴 때. */
  actionRef?: Ref<HTMLButtonElement>;
}

/**
 * 선택지 섹션 — 제목(Headline `<h3>`)·설명(Footnote) + 같은 무게의 중립 버튼(`pill-glass` + 44pt 보완). 구분선은 InfoRows와 같은
 * `border-separator`이고 섹션 사이에만 그린다(`last:border-b-0`, 이중 구분선 방지).
 * 구독 해지 두 선택지(BILL-8C, `features/billing` `CancelChoice`에서 승격)와 해외 서버 이용 동의 관리(정책 2026-12 P1b)가 함께 쓴다.
 * `status`·`action`·`headingRef`·`disabled`를 넘기지 않으면 승격 전 DOM 그대로다.
 */
export function ChoiceSection({
  title,
  lines,
  status,
  actionLabel,
  onSelect,
  busy = false,
  disabled = false,
  action,
  headingRef,
  actionRef,
}: ChoiceSectionProps) {
  const heading = (
    <h3
      ref={headingRef}
      tabIndex={headingRef ? -1 : undefined}
      className={headingRef ? `${HEADLINE} outline-none` : HEADLINE}
    >
      {title}
    </h3>
  );
  return (
    <section className="border-separator flex flex-col gap-2 border-b py-3 break-keep last:border-b-0">
      {status ? (
        <div className="flex flex-wrap items-center gap-2">
          {heading}
          {status}
        </div>
      ) : (
        heading
      )}
      {lines.map((line) => (
        <p key={line} className={FOOTNOTE}>
          {line}
        </p>
      ))}
      {action ??
        (actionLabel && onSelect ? (
          <Button
            ref={actionRef}
            variant="pill-glass"
            className={`${PILL_TOUCH} self-start`}
            disabled={busy || disabled}
            aria-busy={busy || undefined}
            onClick={onSelect}
          >
            {actionLabel}
          </Button>
        ) : null)}
    </section>
  );
}
