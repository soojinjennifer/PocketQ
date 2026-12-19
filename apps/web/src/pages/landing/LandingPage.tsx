import { SignupPreConsentDialog } from "../../features/auth/SignupPreConsentDialog";
import { useSignupPreConsent } from "../../features/auth/useSignupPreConsent";
import { CtaSection } from "../../features/landing/CtaSection";
import { DemoSection } from "../../features/landing/DemoSection";
import { ExplainVideoSection } from "../../features/landing/ExplainVideoSection";
import { HeroSlider } from "../../features/landing/HeroSlider";
import { LandingFooter } from "../../features/landing/LandingFooter";
import { LandingNav } from "../../features/landing/LandingNav";
import { StepSliderSection } from "../../features/landing/StepSliderSection";
import { VideoSection } from "../../features/landing/VideoSection";
import { WhySection } from "../../features/landing/WhySection";
import { ModalScope } from "../../shared/ui/modal-scope/ModalScope";
import { YouTubePlaybackGroup } from "../../shared/ui/video-embed/YouTubePlaybackGroup";

interface LandingPageProps {
  isSignedIn?: boolean;
}

/**
 * 랜딩 페이지(`/home.html`, Figma v2 `Supuling Landing · Desktop 1440 · v2` `550:141`). 섹션 조립만 한다.
 * 순서: Hero 슬라이더 → 설명 영상 → Why → How it works(단계 슬라이더) → 진단 결과 → 시작하기 → How to use → Footer.
 * YouTube 영상(How to use)은 `YouTubePlaybackGroup` 안에 둔다(그룹 재생 규칙 유지).
 * 소셜 로그인은 `features/auth`의 사전 동의 시작(`useSignupPreConsent().start`)을 CTA에 주입한다(feature 간 직접 참조 금지, frontend.md §1).
 * 개정본(2026-12-30~)은 소셜 버튼을 누르면 OAuth 전에 사전 동의 대화상자(A안)를 `ModalScope` overlay로 띄운다(열린 동안 랜딩 본문 inert).
 * 로그인 여부는 세션을 확인한 `LandingApp`이 내려 준다(앱 로고 `?from=app`으로 온 로그인 사용자만 `true`).
 */
export function LandingPage({ isSignedIn = false }: LandingPageProps) {
  const preConsent = useSignupPreConsent();
  return (
    <ModalScope overlay={<SignupPreConsentDialog preConsent={preConsent} />}>
      <div className="bg-landing-bg-page text-landing-label-ink font-landing-sans min-h-dvh overflow-x-clip break-keep">
        <LandingNav isSignedIn={isSignedIn} />
        <YouTubePlaybackGroup>
          <main id="main" tabIndex={-1} className="outline-none">
            <HeroSlider />
            <ExplainVideoSection />
            <WhySection />
            <StepSliderSection />
            <DemoSection />
            <CtaSection onStartOAuth={preConsent.start} isSignedIn={isSignedIn} />
            <VideoSection />
          </main>
        </YouTubePlaybackGroup>
        <LandingFooter />
      </div>
    </ModalScope>
  );
}
