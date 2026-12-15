import { LANDING_FOCUS_RING, LANDING_HIT_AREA } from "./landingStyles";

/**
 * Hero 슬라이더 알약 버튼(Figma `550:158`·`550:164`, 2026-12-15 오너 수정: 48×22, 모바일 `581:358` 32×22, radius 999).
 * 보이는 알약은 작게 두고 터치 영역만 `LANDING_HIT_AREA`로 44×44를 보장한다.
 */
const PILL = `inline-flex h-[22px] w-8 shrink-0 cursor-pointer items-center justify-center rounded-full leading-none font-bold transition-colors md:w-12 ${LANDING_HIT_AREA} ${LANDING_FOCUS_RING}`;

/** 이전(←)·멈춤: `label/on-deep` 14% 면 + 35% 테두리. */
const QUIET_SURFACE = "bg-landing-label-on-deep/14 text-landing-label-on-deep border border-landing-label-on-deep/35";
/** 다음(→): `label/on-deep` 95% 면 + 100% 테두리(Figma에 그림자 없음). */
const STRONG_SURFACE = "bg-landing-label-on-deep/95 text-landing-brand-deep border border-landing-label-on-deep";

interface ArrowProps {
  direction: "prev" | "next";
  label: string;
  onClick: () => void;
}

/** 이전(←)은 조용한 면, 다음(→)은 강조 면(Figma). 글자 화살표는 장식이고 이름은 `label`이 준다. */
export function SliderArrowButton({ direction, label, onClick }: ArrowProps) {
  const surface = direction === "next" ? STRONG_SURFACE : QUIET_SURFACE;
  return (
    <button type="button" aria-label={label} onClick={onClick} className={`${PILL} ${surface} text-xl`}>
      <span aria-hidden="true">{direction === "next" ? "→" : "←"}</span>
    </button>
  );
}

interface PauseProps {
  paused: boolean;
  /** 무엇을 멈추는지(예: "장면 자동 넘김"). 버튼 이름은 `${subject} 멈춤`/`${subject} 다시 시작`이다. */
  subject: string;
  onToggle: () => void;
}

/**
 * 자동으로 넘어가는 슬라이더의 정지 수단(WCAG 2.2.2 — 5초 넘게 움직이는 내용). Figma에는 없어 이전 버튼과 같은
 * 알약·조용한 면으로 덧붙였다.
 */
export function SliderPauseButton({ paused, subject, onToggle }: PauseProps) {
  return (
    <button
      type="button"
      aria-label={paused ? `${subject} 다시 시작` : `${subject} 멈춤`}
      onClick={onToggle}
      className={`${PILL} ${QUIET_SURFACE} text-sm`}
    >
      <span aria-hidden="true">{paused ? "▶" : "❚❚"}</span>
    </button>
  );
}
