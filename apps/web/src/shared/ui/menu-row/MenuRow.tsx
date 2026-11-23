import type { ReactNode } from "react";
import { Link } from "react-router";
import { ChevronSlot } from "../chevron/ChevronSlot";
import { FOCUS_RING_INSET } from "../focus/focusRing";

interface MenuRowBaseProps {
  label: string;
  /** 오른쪽 값(예: 플랜 이름, 날짜, 동의 상태). */
  value?: ReactNode;
  /** 쉐브론 표시. 기본: 누를 수 있으면(링크) 표시, 버튼(로그아웃)·정적 행은 숨김. */
  showChevron?: boolean;
}

type MenuRowTarget =
  /** 앱 안 이동(react-router). */
  | { to: string; href?: never; onClick?: never }
  /** 외부 문서 — 새 탭으로 연다(이용약관·개인정보처리방침·환불정책). */
  | { href: string; to?: never; onClick?: never }
  /** 동작(로그아웃). */
  | { onClick: () => void; to?: never; href?: never }
  /** 정보만 보여 주는 행. */
  | { to?: never; href?: never; onClick?: never };

type MenuRowProps = MenuRowBaseProps & MenuRowTarget;

const ROW_STYLE = "border-separator flex w-full items-center gap-3 border-b py-3 text-left";
const INTERACTIVE_STYLE = `${ROW_STYLE} cursor-pointer ${FOCUS_RING_INSET}`;

/**
 * Figma `493:482` 메뉴 행(설정 화면 `494:491`) — 17/22 라벨 + 15/20 값 + 24px 쉐브론, 위아래 12px(46px), 마지막 행도 구분선.
 */
export function MenuRow({ label, value, showChevron, to, href, onClick }: MenuRowProps) {
  const isLink = to !== undefined || href !== undefined;
  const chevron = showChevron ?? isLink;
  const content = (
    <>
      <span className="text-label-primary min-w-0 flex-1 text-[17px] leading-[22px]">
        {label}
        {href !== undefined ? (
          <>
            {" "}
            <span className="sr-only">(새 탭)</span>
          </>
        ) : null}
      </span>
      {/* 접근 가능한 이름이 "라벨 값"으로 띄어 읽히게(flex 안이라 화면에는 드러나지 않음). */}
      {value !== undefined ? " " : null}
      {value !== undefined ? (
        <span className="text-label-secondary shrink-0 text-[15px] leading-[20px]">{value}</span>
      ) : null}
      {chevron ? <ChevronSlot direction="right" /> : null}
    </>
  );

  if (to !== undefined) {
    return (
      <Link to={to} className={INTERACTIVE_STYLE}>
        {content}
      </Link>
    );
  }
  if (href !== undefined) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className={INTERACTIVE_STYLE}>
        {content}
      </a>
    );
  }
  if (onClick !== undefined) {
    return (
      <button type="button" onClick={onClick} className={INTERACTIVE_STYLE}>
        {content}
      </button>
    );
  }
  return <div className={ROW_STYLE}>{content}</div>;
}
