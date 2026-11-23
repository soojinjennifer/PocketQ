import { useEffect, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import { getPostAuthDestination } from "./postAuthDestination";
import { readReturnToState } from "./returnTo";
import { useAuth } from "./useAuth";

interface PublicOnlyRouteProps {
  children: ReactNode;
}

/**
 * /login, /register 등 공개 전용 라우트 가드 — 이미 인증된 사용자는
 * 학년 설정 여부에 따라 /grade-setup 또는 /solve로 이동시킨다.
 */
export function PublicOnlyRoute({ children }: PublicOnlyRouteProps) {
  const { status, user, holdPublicRedirect } = useAuth();
  const navigate = useNavigate();
  const locationState: unknown = useLocation().state;

  useEffect(() => {
    if (status === "authenticated" && !holdPublicRedirect) {
      // 결제 Phase 2 F7: 보호 라우트가 넘긴 `/billing/` 복귀 경로가 있으면 그쪽(LoginPage 완료 팝업과 같은 목적지).
      void navigate(readReturnToState(locationState) ?? getPostAuthDestination(user), { replace: true });
    }
  }, [status, user, holdPublicRedirect, navigate, locationState]);

  if (status === "authenticated" && !holdPublicRedirect) {
    return null;
  }

  return <>{children}</>;
}
