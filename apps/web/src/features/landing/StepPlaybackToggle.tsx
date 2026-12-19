import { LANDING_FOCUS_RING, LANDING_HIT_AREA } from "./landingStyles";

interface StepPlaybackToggleProps {
  /** 1부터 센 현재 단계. */
  stepNumber: number;
  /** 지금 영상이 재생·자동 넘김 중인지(보이는 문구). */
  playing: boolean;
  /** 사용자가 멈춤을 눌렀는지(버튼이 할 일). */
  userPaused: boolean;
  /** 동작 줄이기: 재생하지 않으므로 버튼 대신 정적 문구만 둔다. */
  reducedMotion: boolean;
  /** 현재 영상 재생 비율(0~1). */
  progress: number;
  onToggle: () => void;
}

const LINE = "text-landing-brand-green m-0 text-[13px] font-bold";

/**
 * Figma `Now Playing`(13 Bold `brand/green` "▶ STEP n 화면 설명 재생 중" + 재생 막대 300×4). 이 줄 자체를 자동 넘김
 * 멈춤/다시 시작 버튼으로 쓴다(WCAG 2.2.2 — 단계 카드의 멈춤 버튼이 Figma에서 빠졌다). 재생 막대는 1024 이상에서만
 * 보인다(모바일 Figma에는 이 줄이 없지만 정지 수단으로 문구만 남긴다).
 */
export function StepPlaybackToggle({
  stepNumber,
  playing,
  userPaused,
  reducedMotion,
  progress,
  onToggle,
}: StepPlaybackToggleProps) {
  const status = `STEP ${stepNumber} 화면 설명 ${playing ? "재생 중" : "멈춤"}`;

  return (
    <div className="flex w-full flex-col items-start gap-2">
      {reducedMotion ? (
        <p className={LINE}>{status}</p>
      ) : (
        <button
          type="button"
          onClick={onToggle}
          className={`${LINE} cursor-pointer self-start text-left ${LANDING_HIT_AREA} ${LANDING_FOCUS_RING}`}
        >
          <span aria-hidden="true">{playing ? "▶ " : "❚❚ "}</span>
          {status}
          <span className="sr-only">{userPaused ? " — 자동 넘김 다시 시작" : " — 자동 넘김 멈춤"}</span>
        </button>
      )}
      <span
        aria-hidden="true"
        className="bg-landing-border-edge hidden h-1 w-full overflow-hidden rounded-full lg:block"
      >
        <span className="bg-landing-brand-green block h-full rounded-full" style={{ width: `${progress * 100}%` }} />
      </span>
    </div>
  );
}
