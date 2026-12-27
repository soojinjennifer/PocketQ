import type { MouseEventHandler } from "react";
import { LANDING_FROM_APP_HREF } from "../../lib/navigation/landing";
import { LOGO_RADIUS_CLASS, Logo } from "./Logo";

interface LogoHomeLinkProps {
  /** 이동 전에 가로챌 때만 넘긴다(풀이 화면의 "홈으로 갈까요?" 확인). 없으면 일반 링크로 바로 이동한다. */
  onClick?: MouseEventHandler<HTMLAnchorElement>;
}

/**
 * 로그인 화면 헤더의 로고(52px) — 누르면 랜딩(`/home.html?from=app`)으로 간다. 랜딩은 React Router 밖의 별도
 * 문서라 `Link`가 아니라 `<a>`를 쓴다. 풀이 화면에만 있던 링크를 마이페이지·설정·결제 헤더로 넓혔다(2026-12-27 오너 결정).
 */
export function LogoHomeLink({ onClick }: LogoHomeLinkProps) {
  return (
    <a
      href={LANDING_FROM_APP_HREF}
      aria-label="수풀잉 홈"
      onClick={onClick}
      className={`focus-visible:ring-brand block ${LOGO_RADIUS_CLASS.small} outline-none focus-visible:ring-2 focus-visible:ring-offset-2`}
    >
      <Logo size="small" />
    </a>
  );
}
