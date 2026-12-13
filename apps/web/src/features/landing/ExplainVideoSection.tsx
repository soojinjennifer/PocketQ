import { useRef } from "react";
import explainPosterUrl from "../../assets/landing/explain-poster.webp";
import explainVideoUrl from "../../assets/landing/explain-720.mp4";
import { useInView } from "../../shared/lib/dom/useInView";
import { usePrefersReducedMotion } from "../../shared/lib/dom/usePrefersReducedMotion";
import { useMutedAutoplay } from "./useMutedAutoplay";

/**
 * 설명 영상(Figma v2 `550:182`, 오너 제공 `supuling_설명영상.mp4` 54초). `brand/deeper` 띠가 화면 폭을 채우고 영상은 16:9로
 * 꽉 찬다. 화면 안에 있을 때만 음소거로 반복 재생하고, 정지 수단(WCAG 2.2.2)으로 기본 컨트롤을 둔다.
 * 영상 속 문구를 화면 읽기 프로그램용 이름(`aria-label`)으로 요약한다.
 */
export function ExplainVideoSection() {
  const sectionRef = useRef<HTMLElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const prefersReducedMotion = usePrefersReducedMotion();
  const onScreen = useInView(sectionRef, { threshold: 0.3, once: false });
  useMutedAutoplay(videoRef, onScreen && !prefersReducedMotion);

  return (
    <section ref={sectionRef} aria-label="수풀잉 설명 영상" className="bg-landing-brand-deeper">
      <video
        ref={videoRef}
        src={explainVideoUrl}
        poster={explainPosterUrl}
        width={1280}
        height={720}
        muted
        loop
        playsInline
        controls
        preload="metadata"
        aria-label="수풀잉 설명 영상: 궁금한 개념과 풀이 과정을 내가 알 수 있을 때까지, 끝까지! 언제든지! AI가 원리를 알려주고, 내가 푼 방법을 하나하나 읽고 어디까지 맞혔는지 알려줘요. 내 방법 그대로 이어서, 혹은 다른 방법으로 더 잘 풀 수 있게."
        className="mx-auto block aspect-video h-auto w-full max-w-[1920px] object-cover"
      />
    </section>
  );
}
