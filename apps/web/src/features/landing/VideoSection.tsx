import { LandingVideoFrame } from "./LandingVideoFrame";
import { SectionHeader } from "./SectionHeader";
import { LANDING_DARK_BAND_INNER, LANDING_SCROLL_MARGIN } from "./landingStyles";

/**
 * How to use(Figma v2 `548:1535`) — `brand/deep` 전체 폭 배경. GNB `사용방법`의 목적지(`#how-to-use`).
 * 2026-12-14 오너 요청으로 1분 사용 방법 영상(`jI4vfnx2AEk`) 대신 설치 영상(`2RgyXWjlH9I`)을 보여준다(부제도 설치 안내로).
 * 화면 가운데에 오면 음소거로 자동 재생한다(D2-1).
 */
export function VideoSection() {
  return (
    <section
      id="how-to-use"
      aria-labelledby="video-title"
      className={`bg-landing-brand-deep ${LANDING_SCROLL_MARGIN}`}
    >
      <div className={LANDING_DARK_BAND_INNER}>
        <SectionHeader
          titleId="video-title"
          align="center"
          tone="dark"
          eyebrow="How to use"
          title="자, 이제 직접 써보세요!"
          subtitle="설치 없이 브라우저에서 홈 화면에 추가하면 앱처럼 열려요."
        />
        <LandingVideoFrame
          videoId="2RgyXWjlH9I"
          title="수풀잉 설치"
          caption="수풀잉 설치 영상"
          autoplayOnView
        />
      </div>
    </section>
  );
}
