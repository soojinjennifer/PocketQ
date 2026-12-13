import { LANDING_FOCUS_RING } from "./landingStyles";

type Tone = "light" | "dark";

/** 원형 슬라이더 버튼(Figma v2 Hero·Step Slider ←/→, 지름 48~52). `dark`는 영상 위(Hero). */
const ROUND =
  "inline-flex size-12 shrink-0 cursor-pointer items-center justify-center rounded-full text-xl leading-none font-bold transition-colors";

const TONE_STYLES: Record<Tone, { quiet: string; strong: string }> = {
  dark: {
    quiet: "bg-landing-label-on-deep/15 text-landing-label-on-deep border border-landing-label-on-deep/35",
    strong: "bg-landing-label-on-deep text-landing-brand-deep shadow-landing-button-soft",
  },
  light: {
    quiet: "bg-bg-canvas text-landing-brand-deep border border-landing-border-edge shadow-landing-soft",
    strong: "bg-landing-brand-deep text-label-on-dark shadow-landing-button-soft",
  },
};

interface ArrowProps {
  direction: "prev" | "next";
  tone: Tone;
  label: string;
  onClick: () => void;
}

/** 이전(←)은 조용한 면, 다음(→)은 강조 면(Figma). 글자 화살표는 장식이고 이름은 `label`이 준다. */
export function SliderArrowButton({ direction, tone, label, onClick }: ArrowProps) {
  const surface = direction === "next" ? TONE_STYLES[tone].strong : TONE_STYLES[tone].quiet;
  return (
    <button type="button" aria-label={label} onClick={onClick} className={`${ROUND} ${surface} ${LANDING_FOCUS_RING}`}>
      <span aria-hidden="true">{direction === "next" ? "→" : "←"}</span>
    </button>
  );
}

interface PauseProps {
  tone: Tone;
  paused: boolean;
  /** 무엇을 멈추는지(예: "단계 자동 넘김"). 버튼 이름은 `${subject} 멈춤`/`${subject} 다시 시작`이다. */
  subject: string;
  onToggle: () => void;
}

/**
 * 자동으로 넘어가는 슬라이더의 정지 수단(WCAG 2.2.2 — 5초 넘게 움직이는 내용). Figma에는 없어 조용한 면으로 덧붙였다.
 */
export function SliderPauseButton({ tone, paused, subject, onToggle }: PauseProps) {
  return (
    <button
      type="button"
      aria-label={paused ? `${subject} 다시 시작` : `${subject} 멈춤`}
      onClick={onToggle}
      className={`${ROUND} ${TONE_STYLES[tone].quiet} text-sm ${LANDING_FOCUS_RING}`}
    >
      <span aria-hidden="true">{paused ? "▶" : "❚❚"}</span>
    </button>
  );
}
