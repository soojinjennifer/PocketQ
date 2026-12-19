import { useState } from "react";
import ctaLogoUrl from "../../assets/landing/cta-logo-720.webp";
import { LandingButton } from "./LandingButton";
import { LandingTextLink } from "./LandingTextLink";
import { LANDING_BODY_L, LANDING_SCROLL_MARGIN } from "./landingStyles";

export type LandingOAuthProvider = "kakao" | "google";

interface CtaSectionProps {
  /**
   * 소셜 로그인 시작. 랜딩 feature는 다른 feature(auth)를 직접 참조하지 않으므로 페이지가 주입한다(frontend.md §1).
   * 성공하면 브라우저가 Provider로 이동하고, 실패하면 `error` 메시지를 돌려준다.
   */
  onStartOAuth: (provider: LandingOAuthProvider) => Promise<{ error: string | null }>;
  /**
   * 로그인한 사용자가 앱 안(풀이 화면 로고, `?from=app`)에서 온 경우 `true`. 소셜 로그인 버튼·이메일 링크 대신
   * 서비스 루트(`/`)로 돌아가는 "계속 풀기" 버튼 하나만 보인다(오너 결정 D-1).
   */
  isSignedIn?: boolean;
}

/** 로그인 사용자의 "계속 풀기" 목적지 — 서비스 루트. 앱의 `/`가 학년 설정 여부에 따라 다시 나눠 보낸다. */
const SERVICE_ROOT_HREF = "/";
/** 이메일 로그인·가입 화면(오너 결정 D-2). */
const EMAIL_LOGIN_HREF = "/login";

/** 기기 안내 문구(오너 결정 4) — 폰·세로 화면 사용자에게 가로 화면 요구를 미리 알린다. */
/** 768 미만(Figma 모바일 `581:423`): 버튼이 폭을 채우고 Button Soft 그림자. */
const MOBILE_BLOCK_BUTTON = "w-full md:w-auto max-md:shadow-landing-button-soft";

export const LANDING_DEVICE_NOTICE = "iPad 가로 화면에 최적화되어 있어요";

/**
 * CTA · 시작하기(`447:131`). 랜딩 v2(Figma 코멘트): `brand/tint` 띠가 화면 좌우 끝까지 닿고 모서리 0, 테두리·그림자 없음.
 * 내용은 가운데 940 폭(Figma 좌우 padding 250, 2026-12-14 오너 수정)에서 1024 이상 같은 폭 2열(454 + gap 32 + 454), 세로 가운데 정렬.
 * 진행 중에는 두 버튼을 `disabled` + `aria-busy`로 막는다(기존 로그인 화면 패턴, §7.1).
 */
export function CtaSection({ onStartOAuth, isSignedIn = false }: CtaSectionProps) {
  const [pendingProvider, setPendingProvider] = useState<LandingOAuthProvider | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleStart = async (provider: LandingOAuthProvider) => {
    setErrorMessage(null);
    setPendingProvider(provider);
    const result = await onStartOAuth(provider);
    setPendingProvider(null);
    if (result.error) {
      setErrorMessage(result.error);
    }
  };

  const isBusy = pendingProvider !== null;

  return (
    <section id="start" aria-labelledby="start-title" className={LANDING_SCROLL_MARGIN}>
      <div className="bg-landing-brand-tint">
        <div className="mx-auto flex w-full max-w-[988px] flex-col gap-8 px-6 py-14 md:py-16 lg:flex-row lg:items-center lg:py-[88px]">
          <div className="flex min-w-0 flex-col gap-4 lg:flex-1">
            {/* 768 미만(Figma 모바일 `578:505`): 제목 옆에 작은 로고(91×69, gap 15). 768 이상은 오른쪽 열의 큰 이미지. */}
            <div className="flex items-center gap-[15px]">
              <h2
                id="start-title"
                className="text-landing-brand-deep m-0 text-3xl leading-[1.15] font-extrabold tracking-[-1.2px] max-md:whitespace-nowrap md:text-4xl lg:text-5xl"
              >
                오늘 막힌 문제,
                <br />
                지금 바로 풀어봐요.
              </h2>
              <img
                src={ctaLogoUrl}
                alt=""
                aria-hidden="true"
                width={91}
                height={69}
                loading="lazy"
                decoding="async"
                className="h-[69px] w-[91px] min-w-0 object-contain opacity-80 md:hidden"
              />
            </div>
            <p className={`text-landing-brand-deep m-0 md:text-balance ${LANDING_BODY_L}`}>
              {/* 오너 Figma 문구(2026-12-14). 수집 안내는 PRD AUTH-4에 따라 "이메일·닉네임·학년과 동의 기록"을 유지한다.
                  로그인 사용자에게는 가입 안내 대신 이어 풀기 안내(2026-12-16 오너 요청). */}
              PC에서, 혹은 iPad, 갤럭시 탭에서 열고, 홈 화면에 추가하면 다운로드 없이 앱처럼 쓸 수 있어요.{" "}
              {isSignedIn
                ? "이미 로그인되어 있어요. 풀던 문제로 바로 돌아갈 수 있습니다!"
                : "이메일·닉네임·학년과 동의 기록만으로 바로 가입할 수 있습니다!"}
            </p>
            {isSignedIn ? (
              <div className="flex flex-col gap-3 md:flex-row md:flex-wrap">
                <LandingButton as="a" href={SERVICE_ROOT_HREF} variant="primary-m" className={MOBILE_BLOCK_BUTTON}>
                  계속 풀기
                </LandingButton>
              </div>
            ) : (
              <>
                <div className="flex flex-col gap-3 md:flex-row md:flex-wrap">
                  <LandingButton
                    as="button"
                    variant="kakao-m"
                    className={MOBILE_BLOCK_BUTTON}
                    disabled={isBusy}
                    aria-busy={pendingProvider === "kakao"}
                    onClick={() => void handleStart("kakao")}
                  >
                    카카오로 시작하기
                  </LandingButton>
                  <LandingButton
                    as="button"
                    variant="secondary-m"
                    className={`${MOBILE_BLOCK_BUTTON} max-md:font-bold`}
                    disabled={isBusy}
                    aria-busy={pendingProvider === "google"}
                    onClick={() => void handleStart("google")}
                  >
                    Google로 시작하기
                  </LandingButton>
                </div>
                {/* Figma `Landing/Text Link`(`588:103`): 데스크톱 `551:254`는 버튼 줄 바로 아래, 모바일 `581:420`은 버튼과 기기 안내 사이. */}
                <LandingTextLink href={EMAIL_LOGIN_HREF}>이메일로 로그인 · 가입하기</LandingTextLink>
              </>
            )}
            <p className="text-landing-label-ink/72 md:text-landing-label-ink m-0 text-sm">{LANDING_DEVICE_NOTICE}</p>
            {errorMessage ? (
              <p role="alert" className="text-landing-brand-deep m-0 text-sm font-semibold">
                {errorMessage}
              </p>
            ) : null}
          </div>
          <div className="bg-landing-brand-tint rounded-landing-media mx-auto hidden aspect-[484/360] w-full max-w-[484px] items-center justify-center overflow-hidden md:flex lg:mx-0 lg:flex-1">
            <img
              src={ctaLogoUrl}
              alt="수풀잉"
              width={720}
              height={720}
              loading="lazy"
              decoding="async"
              className="aspect-square h-full max-w-full object-contain opacity-80"
            />
          </div>
        </div>
      </div>
    </section>
  );
}
