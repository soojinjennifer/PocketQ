import { useEffect, useRef, useState } from "react";
import { useHorizontalSwipe } from "../../shared/lib/dom/useHorizontalSwipe";
import { useInView } from "../../shared/lib/dom/useInView";
import { usePrefersReducedMotion } from "../../shared/lib/dom/usePrefersReducedMotion";
import { HOW_IT_WORKS_STEPS, type HowItWorksStep } from "./howItWorksSteps";
import { LandingBadge } from "./LandingBadge";
import { SectionHeader } from "./SectionHeader";
import { StepPlaybackToggle } from "./StepPlaybackToggle";
import { StepProgress } from "./StepProgress";
import { LANDING_CANVAS_SURFACE, LANDING_CONTAINER, LANDING_SCROLL_MARGIN } from "./landingStyles";

const STEP_COUNT = HOW_IT_WORKS_STEPS.length;

function stepAt(index: number): HowItWorksStep {
  const step = HOW_IT_WORKS_STEPS[index];
  if (!step) {
    throw new Error(`단계 ${index}가 없다`);
  }
  return step;
}

/**
 * How it works · 자기주도 공부법(Figma `551:158`·모바일 `581:390`, Step Slider `555:390`, 2026-12-15 오너 수정).
 * GNB `수풀잉이란?`의 목적지(`#how`). 위 진행 바 → 아래 플레이어(왼쪽 설명, 오른쪽 화면 설명 영상).
 * 진행 바 칸을 누르거나(←/→ 키) 플레이어를 가로로 밀면 그 단계로 간다(4 → 1, 1 → 4 순환).
 * 영상은 화면에 보일 때 음소거로 재생되고, 끝나면 다음 단계로 넘어간다. `Now Playing` 줄이 자동 넘김 멈춤 버튼이다.
 * 동작 줄이기·화면 밖에서는 재생과 자동 넘김을 하지 않는다. 영상을 재생할 수 없으면(저전력 모드 등) 5초 타이머로 넘긴다.
 */
export function StepSliderSection() {
  const [active, setActive] = useState(0);
  const [userPaused, setUserPaused] = useState(false);
  const [progress, setProgress] = useState(0);
  const sectionRef = useRef<HTMLElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const prefersReducedMotion = usePrefersReducedMotion();
  const onScreen = useInView(sectionRef, { threshold: 0.25, once: false });
  const autoplay = !prefersReducedMotion && !userPaused && onScreen;
  const step = stepAt(active);

  const go = (index: number) => {
    setProgress(0);
    setActive(((index % STEP_COUNT) + STEP_COUNT) % STEP_COUNT);
  };

  const swipeHandlers = useHorizontalSwipe({
    onSwipe: (direction) => go(active + (direction === "next" ? 1 : -1)),
  });

  // 단계가 바뀌면(또는 재생 조건이 바뀌면) 화면 설명 영상을 처음부터 재생하거나 멈춘다.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    video.muted = true;
    if (!autoplay) {
      video.pause();
      return;
    }
    let fallback: number | undefined;
    Promise.resolve(video.play()).catch(() => {
      fallback = window.setTimeout(() => {
        setProgress(0);
        setActive((current) => (current + 1) % STEP_COUNT);
      }, 5000);
    });
    return () => window.clearTimeout(fallback);
  }, [active, autoplay]);

  return (
    <section
      ref={sectionRef}
      id="how"
      aria-labelledby="how-title"
      aria-roledescription="carousel"
      className={`flex flex-col gap-7 pt-20 pb-10 lg:gap-8 lg:py-24 ${LANDING_SCROLL_MARGIN}`}
    >
      <div className={LANDING_CONTAINER}>
        <SectionHeader
          titleId="how-title"
          eyebrow="HOW IT WORKS"
          title={
            <>
              수학이 어렵기만 한
              <br />
              모두를 위한
              <br />
              자기주도 수학 공부법
            </>
          }
        />
      </div>

      <div className={`${LANDING_CONTAINER} flex flex-col gap-8 lg:gap-7`}>
        <StepProgress steps={HOW_IT_WORKS_STEPS} active={active} onSelect={go} />

        <div
          {...swipeHandlers}
          className="grid touch-pan-y items-center gap-5 lg:grid-cols-[300px_1fr] lg:gap-8"
        >
          <div className="flex flex-col items-start gap-4">
            <div
              className="flex flex-col items-start gap-4"
              aria-live={autoplay ? "off" : "polite"}
            >
              <LandingBadge variant="tint-l">{`STEP ${active + 1} · ${step.tag}`}</LandingBadge>
              <h3 className="text-landing-brand-deep m-0 text-[28px] leading-[1.3] font-extrabold tracking-[-0.5px]">
                {step.title.map((line, i) => (
                  <span key={line}>
                    {i > 0 ? <br /> : null}
                    {line}
                  </span>
                ))}
              </h3>
              <p className="text-landing-label-ink m-0 text-[15px] leading-[1.6] whitespace-pre-line">
                {step.description}
              </p>
            </div>
            <StepPlaybackToggle
              stepNumber={active + 1}
              playing={autoplay}
              userPaused={userPaused}
              reducedMotion={prefersReducedMotion}
              progress={progress}
              onToggle={() => setUserPaused((paused) => !paused)}
            />
          </div>
          <div
            className={`${LANDING_CANVAS_SURFACE} rounded-landing-panel shadow-landing-soft p-[9px] md:p-3`}
          >
            <video
              key={step.video}
              ref={videoRef}
              src={step.video}
              poster={step.poster}
              width={1280}
              height={850}
              muted
              playsInline
              preload="auto"
              aria-label={`STEP ${active + 1} 화면 설명: ${step.screenNote}`}
              onTimeUpdate={(event) => {
                const { currentTime, duration } = event.currentTarget;
                setProgress(duration > 0 ? currentTime / duration : 0);
              }}
              onEnded={() => {
                if (autoplay) {
                  go(active + 1);
                }
              }}
              className="bg-bg-canvas rounded-landing-video-inner block aspect-[1280/850] h-auto w-full object-contain"
            />
          </div>
        </div>
      </div>
    </section>
  );
}
