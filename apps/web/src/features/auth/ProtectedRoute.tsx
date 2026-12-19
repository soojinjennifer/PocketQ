import { useEffect, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import { Spinner } from "../../shared/ui/spinner/Spinner";
import { clearPendingSignupConsent } from "./pendingSignupConsent";
import { sanitizeReturnTo } from "./returnTo";
import { needsConsentGate } from "./signupConsent";
import { SignupConsentGate } from "./SignupConsentGate";
import { useAuth } from "./useAuth";
import { useSignupConsentEventSync } from "./useSignupConsentEventSync";

interface ProtectedRouteProps {
  children: ReactNode;
}

/**
 * 인증이 필요한 라우트 공용 가드.
 * /grade-setup, /solve, /mypage, /camera, /camera/preview 전체가 이 컴포넌트 하나를 재사용한다.
 *
 * 인증됐지만 동의 기록이 완전하지 않은 사용자에게는 원래 화면 대신 최초 동의 게이트를 렌더한다(Gate A, AUTH-11, D2 —
 * `validation`의 `isConsentCurrent`). 판정은 기록만 보고 시각·버전을 보지 않는다 — 개정 시행(2026-12-30) 뒤에도 구버전 동의자를
 * 막지 않는다(일괄 재동의 폐지, `docs/legal/POLICY_2026-12.md` §5). 새 라우트나 이동 없이 같은 경로에서 바꿔 그리므로, 동의가
 * 끝나면 원래 화면이 그대로 이어진다. 동의 판단은 `AuthProvider`의 `user`(→ `USER_UPDATED`)가 기준이며, 저장 응답에서
 * 먼저 동의가 확인되면 그 사용자 id를 기억해 이벤트를 기다리지 않는다(R5).
 */
export function ProtectedRoute({ children }: ProtectedRouteProps) {
  const { status, user } = useAuth();
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const [consentedUserId, setConsentedUserId] = useState<string | null>(null);
  // 개정본 가입 동의를 서버 동의 이력에 남긴다(12/30부터, 보호 화면이 열릴 때 한 번).
  const consentCurrent = status === "authenticated" && !needsConsentGate(user);
  useSignupConsentEventSync(user, consentCurrent);

  // 소셜 버튼 앞 사전 동의(A안)는 동의 기록이 없는 새 계정에만 쓴다 — 이미 동의한 기존 회원으로 들어왔으면 버린다(X-16).
  useEffect(() => {
    if (consentCurrent) clearPendingSignupConsent();
  }, [consentCurrent]);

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

  const isConsentConfirmed = !needsConsentGate(user) || (user !== null && consentedUserId === user.id);
  if (!isConsentConfirmed) {
    // 다른 계정으로 바뀌면 선택 상태를 새로 시작한다.
    return (
      <SignupConsentGate
        key={user?.id ?? ""}
        currentMetadata={user?.user_metadata}
        onConsented={setConsentedUserId}
      />
    );
  }

  return <>{children}</>;
}
