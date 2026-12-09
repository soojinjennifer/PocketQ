import type { ReactNode } from "react";
import { Logo } from "../logo/Logo";

interface PublicPageShellProps {
  /**
   * top: 위쪽 정렬(6A 결제 조건 + 동의 폼), center: 로고 행 아래 남은 높이에서 세로 가운데(6B·6C·6D·철회 링크·만료·잘못된 링크 결과 —
   * Figma 결과 프레임처럼, 오너 확정 2026-12-09). 본문이 길면 `main`이 늘어나 페이지가 스크롤된다(`min-h-dvh`, 잘리지 않음).
   */
  align: "top" | "center";
  children: ReactNode;
  overlay?: ReactNode;
  inert?: boolean;
}

/**
 * 로그인 없이 여는 보호자 화면 틀(Figma `490:264`(유력, 2026-11-29 재매핑)·`507:3201`·`490:329`·`490:349`). 휴대폰에서도 열리므로(ViewportGuard 밖, Q-O2)
 * 좁은 폭부터 반응형이다 — 로고 행(NavTabBar 없음) + 가운데 정렬 본문, safe-area 좌우·아래.
 */
export function PublicPageShell({ align, children, overlay, inert }: PublicPageShellProps) {
  return (
    <div className="bg-bg-primary safe-area-x safe-area-bottom flex min-h-dvh flex-col">
      <header inert={inert} className="px-4 pt-6 sm:px-5">
        <Logo size="small" />
      </header>
      <main
        inert={inert}
        className={`flex flex-1 flex-col items-center px-4 pt-2.5 pb-6 sm:px-6${align === "center" ? " justify-center" : ""}`}
      >
        {children}
      </main>
      {overlay}
    </div>
  );
}
