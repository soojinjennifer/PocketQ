import { Link } from "react-router";
import { ChevronSlot } from "../chevron/ChevronSlot";
import { FOCUS_RING } from "../focus/focusRing";

interface BackLinkProps {
  to: string;
  label: string;
}

/** Figma `501:7796`(유력, 2026-11-29 재매핑, Figma에는 아이콘 있음) 뒤로 가기 링크(설정 화면 "마이페이지") — 15/20 Semibold secondary, 위아래 10px로 44px. */
export function BackLink({ to, label }: BackLinkProps) {
  return (
    <Link
      to={to}
      className={`text-label-secondary inline-flex items-center gap-1 self-start py-2.5 text-[15px] leading-[20px] font-[590] ${FOCUS_RING}`}
    >
      <ChevronSlot direction="left" />
      {label}
    </Link>
  );
}
