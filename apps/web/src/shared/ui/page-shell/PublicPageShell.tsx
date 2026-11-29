import type { ReactNode } from "react";
import { Logo } from "../logo/Logo";

interface PublicPageShellProps {
  children: ReactNode;
  overlay?: ReactNode;
  inert?: boolean;
}

/**
 * 로그인 없이 여는 보호자 화면 틀(Figma `490:264`(유력, 2026-11-29 재매핑)·`507:3201`·`490:329`·`490:349`). 휴대폰에서도 열리므로(ViewportGuard 밖, Q-O2)
 * 좁은 폭부터 반응형이다 — 로고 행(NavTabBar 없음) + 가운데 정렬 본문, safe-area 좌우·아래.
 */
export function PublicPageShell({ children, overlay, inert }: PublicPageShellProps) {
  return (
    <div className="bg-bg-primary safe-area-x safe-area-bottom flex min-h-dvh flex-col">
      <header inert={inert} className="px-4 pt-6 sm:px-5">
        <Logo size="small" />
      </header>
      <main inert={inert} className="flex flex-1 flex-col items-center px-4 pt-2.5 pb-6 sm:px-6">
        {children}
      </main>
      {overlay}
    </div>
  );
}
