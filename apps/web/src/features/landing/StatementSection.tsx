import { Fragment, useRef, type CSSProperties, type ReactNode, type RefObject } from "react";
import demoPosterUrl from "../../assets/landing/demo-loop-poster.webp";
import demoVideoUrl from "../../assets/landing/demo-loop-720.mp4";
import { useInView } from "../../shared/lib/dom/useInView";
import { usePrefersReducedMotion } from "../../shared/lib/dom/usePrefersReducedMotion";
import { useMutedAutoplay } from "./useMutedAutoplay";

/** 한 줄씩 차례로 올라오는 간격(ms). */
const STAGGER_MS = 110;

const REVEAL_BASE = "transition-[opacity,translate,scale] duration-700 ease-out motion-reduce:transition-none";
const REVEAL_HIDDEN = "translate-y-8 opacity-0";
const REVEAL_SHOWN = "translate-y-0 opacity-100";

function revealClass(shown: boolean): string {
  return `${REVEAL_BASE} ${shown ? REVEAL_SHOWN : REVEAL_HIDDEN}`;
}

function delayStyle(index: number): CSSProperties {
  return { transitionDelay: `${index * STAGGER_MS}ms` };
}

/** 화면에 들어오면 줄이 하나씩 올라오는 묶음. 동작 줄이기 사용자에게는 처음부터 다 보인다. */
function useRevealed(ref: RefObject<HTMLElement | null>, threshold: number): boolean {
  const inView = useInView(ref, { threshold });
  const prefersReducedMotion = usePrefersReducedMotion();
  return inView || prefersReducedMotion;
}

interface LineProps {
  shown: boolean;
  index: number;
  className?: string;
  children: ReactNode;
}

function RevealLine({ shown, index, className = "", children }: LineProps) {
  return (
    <span className={`block text-balance ${revealClass(shown)} ${className}`} style={delayStyle(index)}>
      {children}
    </span>
  );
}

/** 문제 제기(흐린 글자) → 수풀잉의 답(밝은 글자 + 민트 강조). 줄바꿈은 1024 이상에서 오너 원문 그대로다. */
const PROBLEM_LINES: readonly ReactNode[] = [
  "학원이나 학교 수학 선생님이 이렇게 풀어라 하는 방법,",
  "그대로 외우고 있지는 않나요?",
  "그럼 조금만 바뀐 문제도 풀기 어려워요.",
];

const EMPHASIS = "text-landing-brand-mint font-bold";

const ANSWER_LINES: readonly ReactNode[] = [
  <>
    <strong className={EMPHASIS}>AI가 원리를 알려주고,</strong>
  </>,
  <>
    <strong className={EMPHASIS}>내가 푼 방법을 하나하나 읽고</strong> 어디까지 맞혔는지 알려줘요.
  </>,
  <>
    <strong className={EMPHASIS}>내 방법 그대로</strong> 이어서 풀 수 있게,
  </>,
  "혹은 다른 방법으로 더 잘 풀 수 있게!",
];

/**
 * Hero 바로 아래 전체 폭 메시지 섹션(오너 요청 2026-12-13, Figma 프레임 없음 — 결정 필요 §3.2b).
 * 배경은 화면 폭(1920까지)을 다 채우고 내용은 가운데 한 열에 모은다. 큰 문구 → 문제 제기 → 답 → 실제 사용 화면(30초
 * 데모 루프) 순서로, 각 묶음이 화면에 들어올 때 줄 단위로 올라온다. 데모 영상은 화면 안에 있을 때만 음소거로 재생한다.
 */
export function StatementSection() {
  const headlineRef = useRef<HTMLDivElement>(null);
  const problemRef = useRef<HTMLParagraphElement>(null);
  const answerRef = useRef<HTMLParagraphElement>(null);
  const deviceRef = useRef<HTMLDivElement>(null);
  const headlineShown = useRevealed(headlineRef, 0.15);
  const problemShown = useRevealed(problemRef, 0.15);
  const answerShown = useRevealed(answerRef, 0.15);
  const deviceShown = useRevealed(deviceRef, 0.1);

  const videoRef = useRef<HTMLVideoElement>(null);
  const prefersReducedMotion = usePrefersReducedMotion();
  const deviceOnScreen = useInView(deviceRef, { threshold: 0.25, once: false });
  useMutedAutoplay(videoRef, deviceOnScreen && !prefersReducedMotion);

  return (
    <section aria-labelledby="statement-title" className="bg-landing-brand-deep relative overflow-hidden">
      {/* 배경 글로우(장식). 내용이 가운데에 모여 보이도록 가운데에만 둔다. */}
      <div
        aria-hidden="true"
        className="bg-landing-brand-green/25 pointer-events-none absolute top-1/3 left-1/2 aspect-square w-[min(90vw,64rem)] -translate-x-1/2 rounded-full blur-3xl"
      />
      <div className="relative mx-auto flex w-full max-w-[1200px] flex-col items-center gap-14 px-6 py-20 text-center md:gap-20 md:py-28 lg:py-36">
        <div ref={headlineRef}>
          <h2
            id="statement-title"
            className="text-landing-label-on-deep m-0 text-4xl leading-[1.2] font-extrabold tracking-tight sm:text-5xl md:text-6xl lg:text-7xl xl:text-8xl"
          >
            <RevealLine shown={headlineShown} index={0}>
              궁금한 개념과 풀이 과정을
            </RevealLine>{" "}
            <RevealLine shown={headlineShown} index={1}>
              내가 알 수 있을 때까지
            </RevealLine>{" "}
            <RevealLine shown={headlineShown} index={2} className="text-landing-brand-mint mt-2">
              <span className="relative inline-block">
                끝까지! 언제든지!
                <span
                  aria-hidden="true"
                  className={`bg-landing-brand-mint absolute inset-x-0 -bottom-1 h-1.5 origin-left rounded-full transition-transform duration-700 ease-out motion-reduce:transition-none md:h-2 ${
                    headlineShown ? "scale-x-100" : "scale-x-0"
                  }`}
                  style={delayStyle(5)}
                />
              </span>
            </RevealLine>
          </h2>
        </div>

        <div className="flex flex-col items-center gap-10 text-lg leading-relaxed md:gap-12 md:text-2xl">
          <p ref={problemRef} className="text-landing-label-on-deep-secondary m-0">
            {PROBLEM_LINES.map((line, index) => (
              <Fragment key={index}>
                <RevealLine shown={problemShown} index={index}>
                  {line}
                </RevealLine>{" "}
              </Fragment>
            ))}
          </p>
          <p ref={answerRef} className="text-landing-label-on-deep m-0">
            {ANSWER_LINES.map((line, index) => (
              <Fragment key={index}>
                <RevealLine shown={answerShown} index={index}>
                  {line}
                </RevealLine>{" "}
              </Fragment>
            ))}
          </p>
        </div>

        <div
          ref={deviceRef}
          className={`w-full max-w-[1040px] ${REVEAL_BASE} ${
            deviceShown ? "translate-y-0 scale-100 opacity-100" : "translate-y-12 scale-95 opacity-0"
          }`}
        >
          <div className="bg-landing-brand-deeper rounded-landing-panel shadow-landing-video-frame p-2 md:p-3">
            <video
              ref={videoRef}
              src={demoVideoUrl}
              poster={demoPosterUrl}
              width={1280}
              height={850}
              muted
              loop
              playsInline
              controls
              preload="metadata"
              aria-label="수풀잉 실제 사용 화면: 손글씨로 문제 입력, 개념 설명, 내 풀이 진단, 단계별 풀이"
              className="rounded-landing-video-inner block aspect-[1280/850] h-auto w-full object-cover"
            />
          </div>
        </div>
      </div>
    </section>
  );
}
