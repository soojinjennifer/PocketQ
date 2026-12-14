import { useEffect, useRef, useState, type CSSProperties } from "react";
import step1PosterUrl from "../../assets/landing/step-1-poster.webp";
import step1VideoUrl from "../../assets/landing/step-1.mp4";
import step2PosterUrl from "../../assets/landing/step-2-poster.webp";
import step2VideoUrl from "../../assets/landing/step-2.mp4";
import step3PosterUrl from "../../assets/landing/step-3-poster.webp";
import step3VideoUrl from "../../assets/landing/step-3.mp4";
import step4PosterUrl from "../../assets/landing/step-4-poster.webp";
import step4VideoUrl from "../../assets/landing/step-4.mp4";
import { useInView } from "../../shared/lib/dom/useInView";
import { usePrefersReducedMotion } from "../../shared/lib/dom/usePrefersReducedMotion";
import { LandingBadge } from "./LandingBadge";
import { SectionHeader } from "./SectionHeader";
import { SliderArrowButton, SliderPauseButton } from "./SliderControls";
import { LANDING_CANVAS_SURFACE, LANDING_CONTAINER, LANDING_SCROLL_MARGIN } from "./landingStyles";

interface Step {
  tag: string;
  /** 카드·플레이어 제목. 두 줄로 나누는 지점(단어 경계)을 둔다. */
  title: readonly [string, string];
  /** 카드 본문(오너가 Figma Step Slider에서 고친 문구, 2026-12-14 — 겹친 공백만 정리). `\n`은 줄바꿈. */
  body: string;
  /** 아래 화면 설명 옆 큰 제목(Figma Step Slider 변형 `Step Title`, 오너 문구 2026-12-14). 카드 제목과 다를 수 있다. */
  playerTitle: readonly string[];
  /** 화면 설명 영상의 화면 읽기 프로그램용 설명(화면에는 보이지 않는다 — Figma에서 설명 문단을 뺐다). */
  screenNote: string;
  video: string;
  poster: string;
}

const STEPS: readonly Step[] = [
  {
    tag: "사진 · 필기 문제 인식",
    title: ["문제를 사진으로 찍거나", "손글씨로 쓰면,"],
    body: "시험지나, 문제집을 찍거나, 사진보관함에서 고르거나, 혹은 Tablet Pencil로 직접 써서 문제를 인식 시킬 수 있어요",
    playerTitle: ["문제를 사진으로 찍거나", "손글씨로 쓰면,"],
    screenNote: "문제집을 찍거나, 사진 보관함에서 고르거나, Apple Pencil로 문제를 쓰는 모습을 화면 설명 영상으로 보여줘요.",
    video: step1VideoUrl,
    poster: step1PosterUrl,
  },
  {
    tag: "풀이 과정 쓰기",
    title: ["풀 수 있는 데까지", "혼자서 한번 풀어 보고,"],
    body: "처음부터 모르겠으면 “아직 못 풀겠어요”를 선택하면 바로 풀이를 알려줘요.\n틀려도 괜찮으니 한번 풀어 보고 “봐 주세요”를 누르면, 내 풀이 과정이 맞았는지 알려줄 수도 있죠!",
    playerTitle: ["봐주세요를 선택하면,", "내가 어디까지 맞았는지", "AI가 바로 체크해줘요"],
    screenNote: "내 풀이를 쓰고 “봐 주세요”를 누르면, 어디까지 맞았는지 진단하는 화면을 보여줘요.",
    video: step2VideoUrl,
    poster: step2PosterUrl,
  },
  {
    tag: "정답과 함께 원리를 끝까지 질문",
    title: ["정답만이 아닌 과정과", "원리를 끝까지 질문하여,"],
    body: "“다른 방법으로”를 고르면 내가 푼 방법과 다른 방법으로도 풀고, 과정과 원리를 설명해요. 관련 질문을 이어서 고르며 끝까지 원리를 깨닫다 보면 응용력이 꾹꾹 채워져요!",
    playerTitle: ["문제에 숨어있는 원리를", "끝까지 이해해서", "응용력을 키울 수 있어요"],
    screenNote: "“내 방법으로 계속”과 “다른 방법으로”를 고르고, 관련 질문을 이어 가는 화면을 보여줘요.",
    video: step3VideoUrl,
    poster: step3PosterUrl,
  },
  {
    tag: "그래프·도형 단계별 설명",
    title: ["텍스트 정답만이 아닌,", "그래프로 풀어야 하는 문제는,"],
    body: "종이 문제집은 최종 정답 그래프만 보이죠? 수풀잉과 함께라면 풀이 과정을 단계별 그래프로 확인하며 논리적인 사고를 길러요.",
    playerTitle: ["그래프를 그리는 과정까지", "단계별로 알려줘서", "과정 이해가 쏙쏙!"],
    screenNote: "풀이 과정을 단계별 그래프로 확인하는 화면을 보여줘요.",
    video: step4VideoUrl,
    poster: step4PosterUrl,
  },
];

const STEP_COUNT = STEPS.length;

function stepAt(index: number): Step {
  const step = STEPS[index % STEP_COUNT];
  if (!step) {
    throw new Error(`단계 ${index}가 없다`);
  }
  return step;
}

/** 카드 폭·간격(Figma 365 / 18). 좁은 화면은 한 장 반쯤 보이게 줄인다. */
const TRACK_VARS = "[--card:280px] [--gap:18px] sm:[--card:340px] lg:[--card:365px]";

/**
 * How it works · 자기주도 공부법(Figma v2 `Landing/Step Slider` `555:390`). GNB `수풀잉이란?`의 목적지(`#how`).
 * 단계마다 아래에 그 카드 문구에 해당하는 화면 설명 영상(5초)이 재생되고, 끝나면 다음 단계로 넘어간다.
 * 카드는 4장뿐이다(2026-12-14 오너 요청: 4번 뒤에 1번이 이어 붙는 무한 루프가 아니라, 4번까지 간 뒤 1번으로 되돌아간다).
 * 넘어갈 때 카드가 왼쪽으로 밀리되, 4번 카드의 오른쪽 끝이 1180 그리드 오른쪽에 닿을 때까지만 민다(뒤에 빈 공간이 생기지 않는다).
 * 4번 다음에는 1번 위치로 다시 밀려 돌아간다. ←/→로 바로 이동하고, 멈춤 버튼으로 자동 넘김을 끈다.
 * 동작 줄이기·화면 밖에서는 재생과 자동 넘김을 하지 않는다. 영상을 재생할 수 없으면(저전력 모드 등) 5초 타이머로 넘긴다.
 */
export function StepSliderSection() {
  const [pos, setPos] = useState(0);
  /** 트랙을 최대로 미는 거리(px). 4번 카드 오른쪽 끝이 그리드 오른쪽에 닿는 지점. 측정 전(또는 jsdom)에는 null. */
  const [maxShift, setMaxShift] = useState<number | null>(null);
  const trackViewportRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLOListElement>(null);
  const [userPaused, setUserPaused] = useState(false);
  const [progress, setProgress] = useState(0);
  const sectionRef = useRef<HTMLElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const prefersReducedMotion = usePrefersReducedMotion();
  const onScreen = useInView(sectionRef, { threshold: 0.25, once: false });
  const autoplay = !prefersReducedMotion && !userPaused && onScreen;
  const active = pos;
  const step = stepAt(active);

  const next = () => {
    setProgress(0);
    setPos((current) => (current + 1) % STEP_COUNT);
  };
  const prev = () => {
    setProgress(0);
    setPos((current) => (current + STEP_COUNT - 1) % STEP_COUNT);
  };

  // 화면 폭이 바뀌면 최대 이동 거리를 다시 잰다. 보이는 폭 = 트랙 칸 폭 − 왼쪽 여백 × 2(그리드 좌우 대칭).
  useEffect(() => {
    const viewport = trackViewportRef.current;
    const track = trackRef.current;
    if (!viewport || !track || typeof ResizeObserver !== "function") {
      return;
    }
    const observer = new ResizeObserver(() => {
      const gutter = parseFloat(getComputedStyle(viewport).paddingLeft) || 0;
      const visible = viewport.clientWidth - gutter * 2;
      setMaxShift(Math.max(0, track.scrollWidth - visible));
    });
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);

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
        setPos((current) => (current + 1) % STEP_COUNT);
      }, 5000);
    });
    return () => window.clearTimeout(fallback);
  }, [active, autoplay]);

  const shift = `${pos} * (var(--card) + var(--gap))`;
  const trackStyle: CSSProperties = {
    transform: `translateX(calc(-1 * ${maxShift === null ? shift : `min(${shift}, ${maxShift}px)`}))`,
  };

  return (
    <section
      ref={sectionRef}
      id="how"
      aria-labelledby="how-title"
      aria-roledescription="carousel"
      className={`flex flex-col gap-7 py-20 lg:py-24 ${LANDING_SCROLL_MARGIN}`}
    >
      <div className={`${LANDING_CONTAINER} flex flex-col gap-7`}>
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
        <div className="flex flex-wrap items-center justify-between gap-4">
          <p className="text-landing-brand-green m-0 text-[13px] font-semibold">
            <span aria-hidden="true">● </span>
            {autoplay ? "자동 재생 중" : "멈춤"}
          </p>
          <div className="flex items-center gap-3">
            <span className="text-landing-label-ink text-[15px] font-semibold tabular-nums">
              <span className="sr-only">단계 </span>
              {`0${active + 1} / 0${STEP_COUNT}`}
            </span>
            <SliderPauseButton
              tone="light"
              paused={userPaused}
              subject="단계 자동 넘김"
              onToggle={() => setUserPaused((paused) => !paused)}
            />
            <SliderArrowButton direction="prev" tone="light" label="이전 단계" onClick={prev} />
            <SliderArrowButton direction="next" tone="light" label="다음 단계" onClick={next} />
          </div>
        </div>
      </div>

      {/* 카드 트랙: 1180 그리드 왼쪽에서 시작해 화면 오른쪽 끝까지 이어지고 잘린다(다음 카드가 살짝 보인다). */}
      <div ref={trackViewportRef} className={`overflow-hidden pl-6 xl:pl-[calc((100vw-1180px)/2+1.5rem)] ${TRACK_VARS}`}>
        <ol
          ref={trackRef}
          className="m-0 flex list-none gap-(--gap) p-0 pt-2 pb-7 transition-transform duration-700 ease-in-out motion-reduce:transition-none"
          style={trackStyle}
        >
          {STEPS.map((item, i) => {
            const isActive = i === active;
            return (
              <li
                key={item.tag}
                aria-current={isActive ? "step" : undefined}
                className={`${LANDING_CANVAS_SURFACE} rounded-landing-card shadow-landing-soft flex w-(--card) shrink-0 flex-col gap-3.5 p-6 lg:p-[26px] ${
                  isActive ? "ring-landing-brand-green ring-2 ring-inset" : ""
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <span aria-hidden="true" className="text-landing-brand-green text-[44px] leading-none font-extrabold">
                    {i + 1}
                  </span>
                  <LandingBadge variant="tint-m">{item.tag}</LandingBadge>
                </div>
                <h3 className="text-landing-brand-deep m-0 text-[21px] leading-[1.2] font-bold">
                  {item.title[0]} <br className="hidden sm:inline" />
                  {item.title[1]}
                </h3>
                <p className="text-landing-label-ink m-0 text-[15px] leading-[1.6] whitespace-pre-line">{item.body}</p>
              </li>
            );
          })}
        </ol>
      </div>

      <div className={`${LANDING_CONTAINER} flex flex-col gap-8`}>
        <div aria-hidden="true" className="flex gap-2">
          {STEPS.map((item, i) => (
            <span
              key={item.tag}
              className={`h-1 flex-1 rounded-full ${i === active ? "bg-landing-brand-green" : "bg-landing-border-edge"}`}
            />
          ))}
        </div>

        <div className="grid items-center gap-8 lg:grid-cols-[300px_1fr]">
          <div className="flex flex-col items-start gap-4" aria-live={autoplay ? "off" : "polite"}>
            <LandingBadge variant="tint-l">{`STEP ${active + 1} · ${step.tag}`}</LandingBadge>
            <p className="text-landing-brand-deep m-0 text-[28px] leading-[1.3] font-extrabold tracking-[-0.5px]">
              {step.playerTitle.map((line, i) => (
                <span key={line}>
                  {i > 0 ? <br /> : null}
                  {line}
                </span>
              ))}
            </p>
            <div className="flex w-full flex-col gap-2">
              <p className="text-landing-brand-green m-0 text-[13px] font-semibold">
                <span aria-hidden="true">▶ </span>
                {`STEP ${active + 1} 화면 설명 ${autoplay ? "재생 중" : "멈춤"}`}
              </p>
              <span aria-hidden="true" className="bg-landing-border-edge block h-1 w-full overflow-hidden rounded-full">
                <span className="bg-landing-brand-green block h-full rounded-full" style={{ width: `${progress * 100}%` }} />
              </span>
            </div>
          </div>
          <div className={`${LANDING_CANVAS_SURFACE} rounded-landing-panel shadow-landing-soft p-2 md:p-3`}>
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
                  next();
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
