import { useEffect } from "react";
import { useNavigate } from "react-router";
import { getPostAuthDestination } from "../features/auth/postAuthDestination";
import { useAuth } from "../features/auth/useAuth";
import {
  INITIAL_URL_IS_AUTH_CALLBACK,
  LANDING_PATH,
  isStandaloneDisplay,
  replaceLocation,
} from "../shared/lib/navigation/landing";
import { Spinner } from "../shared/ui/spinner/Spinner";

interface IndexRedirectProps {
  /** 랜딩(별도 문서)으로 보내는 함수. 기본은 기록을 남기지 않는 `location.replace`(테스트에서 주입). */
  redirectToLanding?: (path: string) => void;
  /** 설치 PWA(standalone)로 실행 중인지 판별(테스트에서 주입). */
  isStandalone?: () => boolean;
  /** 앱이 인증 콜백 주소(오류·토큰·recovery)로 열렸는지(테스트에서 주입). */
  isAuthCallback?: boolean;
}

/**
 * "/" 인덱스 라우트 — 인증 상태에 따라 랜딩(`/home.html`) · /login · (/grade-setup | /solve)로 replace 이동한다.
 * - 비로그인 방문자는 랜딩(`/home.html`, 별도 Vite 엔트리)으로 보낸다. 단, 홈 화면에 설치한 PWA(standalone)는
 *   랜딩을 거치지 않고 지금처럼 /login으로 보낸다(오너 결정 D-3). 인증 콜백 주소로 돌아왔는데 세션이 없으면
 *   (만료된 재설정 링크, 취소·실패한 OAuth) 맥락을 잃지 않도록 /login으로 보낸다.
 * - 세션 확인이 끝나기 전(loading)에는 리다이렉트하지 않고 최소 로딩 화면만 보여준다.
 * - 비밀번호 재설정 링크로 복귀한 경우(recovery 세션)에는 인증 상태여도 /login으로 보내
 *   로그인 화면 위에서 새 비밀번호 팝업을 처리하게 한다(AUTH-10).
 */
export function IndexRedirect({
  redirectToLanding = replaceLocation,
  isStandalone = isStandaloneDisplay,
  isAuthCallback = INITIAL_URL_IS_AUTH_CALLBACK,
}: IndexRedirectProps = {}) {
  const { status, user, isPasswordRecovery } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    if (status === "unauthenticated") {
      if (isAuthCallback || isStandalone()) {
        void navigate("/login", { replace: true });
      } else {
        redirectToLanding(LANDING_PATH);
      }
    } else if (status === "authenticated") {
      void navigate(isPasswordRecovery ? "/login" : getPostAuthDestination(user), {
        replace: true,
      });
    }
  }, [status, user, isPasswordRecovery, navigate, redirectToLanding, isStandalone, isAuthCallback]);

  return (
    <div className="bg-bg-primary flex min-h-dvh items-center justify-center">
      <Spinner label="세션 확인 중" />
    </div>
  );
}
