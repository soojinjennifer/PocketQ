import { useEffect, useRef, useState } from "react";
import problemPosterUrl from "../../assets/landing/hero-problem-poster.webp";
import problemVideoUrl from "../../assets/landing/hero-problem-720.mp4";
import solutionPosterUrl from "../../assets/landing/hero-solution-poster.webp";
import solutionVideoUrl from "../../assets/landing/hero-solution-720.mp4";
import { useInView } from "../../shared/lib/dom/useInView";
import { usePrefersReducedMotion } from "../../shared/lib/dom/usePrefersReducedMotion";
import { SliderArrowButton, SliderPauseButton } from "./SliderControls";
import { LANDING_SCROLL_MARGIN } from "./landingStyles";

interface HeroSlide {
  /** 왼쪽 위 장면 태그(Figma `Video Tag`, 2026-12-14 오너 문구). */
  tag: string;
  video: string;
  poster: string;
  /** 1024 이상에서 줄을 나누는 단위(오너가 Figma `550:156`·`550:170`에서 직접 고친 문구·줄바꿈, 2026-12-14). */
  lines: readonly string[];
}

const SLIDES: readonly HeroSlide[] = [
  {
    tag: "이런 고민 있지 않나요?",
    video: problemVideoUrl,
    poster: problemPosterUrl,
    lines: [
      "학원에서 이유도 모르고 그냥 외우기만 했던 수학, 답답했죠?",
      "혼자 천천히 생각하면서 내가 스스로 풀고,",
      "내가 푸는 방법이 맞았는지",
      "딱 맞춰서 알려주는 선생님이 있으면 얼마나 좋을까?",
    ],
  },
  {
    tag: "어떻게 해결할 수 있을까요?",
    video: solutionVideoUrl,
    poster: solutionPosterUrl,
    lines: [
      "수풀잉은 여러분과 같은 학생의 아이디어로 시작되었습니다",
      "인공지능을 이용해서 내 풀이 방법을 검토해 주고,",
      "궁금증이 풀릴 때까지 질문하면서",
      "답을 끝까지 알려줬으면 좋겠다는 생각, 바로 여기에서부터 출발했습니다.",
    ],
  },
];

/**
 * Hero 슬라이더(Figma v2 `550:154`·`550:168`, 1376×720 radius 30). 장면마다 배경 영상(약 5초)이 음소거로 한 번 재생되고,
 * 끝나면 다음 장면으로 넘어간다(마지막 → 처음 반복). `brand/deeper` 60% 막 위에 가운데 흰 글자 — NanumSquare ac Bold
 * 31px(1024 이상, Figma `NanumSquare_ac Bold 31`), 좁은 폭은 25/19px.
 * 동작 줄이기·화면 밖·사용자가 멈춤을 누른 경우에는 재생과 자동 넘김을 하지 않는다. 배경 영상은 장식이라 숨긴다.
 */
export function HeroSlider() {
  const [index, setIndex] = useState(0);
  const [userPaused, setUserPaused] = useState(false);
  const sectionRef = useRef<HTMLElement>(null);
  const videoRefs = useRef<Array<HTMLVideoElement | null>>([]);
  const prefersReducedMotion = usePrefersReducedMotion();
  const onScreen = useInView(sectionRef, { threshold: 0.3, once: false });
  const autoplay = !prefersReducedMotion && !userPaused && onScreen;

  const go = (next: number) => setIndex((next + SLIDES.length) % SLIDES.length);

  // 장면이 바뀌면 새 장면 영상을 처음부터.
  useEffect(() => {
    const active = videoRefs.current[index];
    if (active) {
      active.currentTime = 0;
    }
  }, [index]);

  useEffect(() => {
    videoRefs.current.forEach((video, i) => {
      if (!video) {
        return;
      }
      video.muted = true;
      if (i === index && autoplay) {
        // 예전 Safari는 Promise 대신 undefined를 돌려준다. 거부되면 포스터가 남고 화살표로 넘길 수 있다.
        Promise.resolve(video.play()).catch(() => {});
      } else {
        video.pause();
      }
    });
  }, [index, autoplay]);

  return (
    <section
      ref={sectionRef}
      id="top"
      aria-roledescription="carousel"
      aria-label="수풀잉 소개"
      className={`px-4 pt-4 pb-6 md:px-8 ${LANDING_SCROLL_MARGIN}`}
    >
      <h1 className="sr-only">수풀잉 · 수학 풀이 진단 튜터</h1>
      <div className="bg-landing-brand-deeper rounded-landing-panel relative mx-auto flex aspect-[4/5] w-full max-w-[1376px] flex-col items-center justify-center gap-8 overflow-hidden px-6 py-16 sm:aspect-video md:aspect-[1376/720] md:gap-10">
        {SLIDES.map((slide, i) => (
          <video
            key={slide.video}
            ref={(element) => {
              videoRefs.current[i] = element;
            }}
            src={slide.video}
            poster={slide.poster}
            muted
            playsInline
            preload={i === 0 ? "auto" : "metadata"}
            aria-hidden="true"
            onEnded={() => {
              if (i === index && autoplay) {
                go(index + 1);
              }
            }}
            className={`absolute inset-0 size-full object-cover transition-opacity duration-700 motion-reduce:transition-none ${
              i === index ? "opacity-100" : "opacity-0"
            }`}
          />
        ))}
        <div aria-hidden="true" className="bg-landing-brand-deeper/60 absolute inset-0" />

        <span className="bg-landing-label-on-deep/15 text-landing-label-on-deep absolute top-4 left-4 rounded-full px-3 py-1.5 text-[13px] font-bold md:top-8 md:left-8">
          <span aria-hidden="true">▶ </span>
          {SLIDES[index]?.tag}
        </span>

        {/* 장면 문구: 같은 칸에 겹쳐 두고 현재 장면만 보인다(전환은 opacity). */}
        <div className="relative grid w-full max-w-[1000px]" aria-live={autoplay ? "off" : "polite"}>
          {SLIDES.map((slide, i) => (
            <p
              key={slide.tag}
              aria-hidden={i !== index}
              className={`text-landing-label-on-deep col-start-1 row-start-1 m-0 text-center text-[19px] leading-[1.65] font-bold text-balance transition-opacity duration-700 motion-reduce:transition-none md:text-[25px] lg:text-[31px] ${
                i === index ? "opacity-100" : "opacity-0"
              }`}
            >
              {slide.lines.map((line, lineIndex) => (
                <span key={line}>
                  {line}
                  {lineIndex < slide.lines.length - 1 ? (
                    <>
                      {" "}
                      <br className="hidden lg:inline" />
                    </>
                  ) : null}
                </span>
              ))}
            </p>
          ))}
        </div>

        <div className="relative flex items-center gap-4 md:gap-5">
          <SliderArrowButton direction="prev" tone="dark" label="이전 장면" onClick={() => go(index - 1)} />
          <div aria-hidden="true" className="flex items-center gap-2">
            {SLIDES.map((slide, i) => (
              <span
                key={slide.tag}
                className={`bg-landing-label-on-deep h-2 rounded-full transition-all duration-300 motion-reduce:transition-none ${
                  i === index ? "w-7" : "w-2 opacity-45"
                }`}
              />
            ))}
          </div>
          <span className="text-landing-label-on-deep-secondary text-sm font-semibold tabular-nums">
            <span className="sr-only">장면 </span>
            {`0${index + 1} / 0${SLIDES.length}`}
          </span>
          <SliderPauseButton
            tone="dark"
            paused={userPaused}
            subject="장면 자동 넘김"
            onToggle={() => setUserPaused((paused) => !paused)}
          />
          <SliderArrowButton direction="next" tone="dark" label="다음 장면" onClick={() => go(index + 1)} />
        </div>
      </div>
    </section>
  );
}
