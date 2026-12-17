import { useEffect, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import { Spinner } from "../../shared/ui/spinner/Spinner";
import { sanitizeReturnTo } from "./returnTo";
import { consentGateModeFor } from "./signupConsent";
import { SignupConsentGate } from "./SignupConsentGate";
import { useAuth } from "./useAuth";

interface ProtectedRouteProps {
  children: ReactNode;
}

/**
 * 인증이 필요한 라우트 공용 가드.
 * /grade-setup, /solve, /mypage, /camera, /camera/preview 전체가 이 컴포넌트 하나를 재사용한다.
 *
 * 인증됐지만 동의가 유효하지 않은 사용자에게는 원래 화면 대신 게이트를 렌더한다(Gate A, D2): 동의 기록이 없으면
 * 최초 동의(AUTH-11), 기록은 있으나 판정 시각의 필요 버전보다 오래됐으면 재동의(AUTH-12, `validation`의 `isConsentCurrent` —
 * 2026-12-30 00:00 KST부터 `2026-12-30` 필요). 판정 시각은 렌더할 때의 시각이다 — 화면에 머무는 동안 시행 시각이 지나면
 * 다음 렌더(이동·세션 이벤트)부터 게이트가 뜬다. 새 라우트나 이동 없이 같은 경로에서 바꿔 그리므로, 동의가 끝나면 원래 화면이
 * 그대로 이어진다. 동의 판단은 `AuthProvider`의 `user`(→ `USER_UPDATED`)가 기준이며, 저장 응답에서
 * 먼저 동의가 확인되면 그 사용자 id를 기억해 이벤트를 기다리지 않는다(R5).
 */
export function ProtectedRoute({ children }: ProtectedRouteProps) {
  const { status, user } = useAuth();
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const [consentedUserId, setConsentedUserId] = useState<string | null>(null);

  useEffect(() => {
    if (status === "unauthenticated") {
      // 결제 Phase 2 F7: `/billing/` 경로만 로그인 후 같은 URL(쿼리 포함)로 돌아오게 state로 넘긴다. 나머지는 기존 그대로.
      const returnTo = sanitizeReturnTo(`${pathname}${search}`);
      void navigate("/login", returnTo ? { replace: true, state: { returnTo } } : { replace: true });
    }
  }, [status, navigate, pathname, search]);

  if (status === "loading") {
    return (
      <div className="bg-bg-primary flex min-h-screen items-center justify-center">
        <Spinner label="세션 확인 중" />
      </div>
    );
  }

  if (status === "unauthenticated") {
    return null;
  }

  const gateMode = consentGateModeFor(user, new Date());
  const isConsentConfirmed = gateMode === null || (user !== null && consentedUserId === user.id);
  if (!isConsentConfirmed) {
    // 모드가 바뀌면(다른 계정 등) 선택 상태를 새로 시작한다.
    return (
      <SignupConsentGate
        key={`${user?.id ?? ""}:${gateMode}`}
        mode={gateMode}
        currentMetadata={user?.user_metadata}
        onConsented={setConsentedUserId}
      />
    );
  }

  return <>{children}</>;
}
