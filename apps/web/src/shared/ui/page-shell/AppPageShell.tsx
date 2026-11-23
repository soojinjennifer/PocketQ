import type { ReactNode } from "react";
import { AppHeader } from "../app-header/AppHeader";

interface AppPageShellProps {
  /** top: 위쪽 정렬(설정·구독 신청 폼), center: 가운데 정렬(연령 선택·대기·처리 중·안내). */
  align: "top" | "center";
  /** 결과 모달이 열린 동안 헤더·본문을 `inert`로(배경으로 초점이 나가지 않게). */
  inert?: boolean;
  /** 모달처럼 `main` 밖에 둘 요소. */
  overlay?: ReactNode;
  children: ReactNode;
}

/**
 * 로그인 사용자 결제·설정 화면 공통 틀(설정 `494:491`, 구독 신청 `489:178`, 결제 결과 `490:364`) — `bg-bg-primary` 전체 화면 +
 * MyPage와 같은 헤더(마이페이지 탭 활성) + 본문. 폭은 본문 안 카드가 `max-w-*`로 정한다.
 */
export function AppPageShell({ align, inert, overlay, children }: AppPageShellProps) {
  return (
    <div className="bg-bg-primary flex min-h-dvh flex-col">
      <AppHeader activeId="mypage" inert={inert} />
      <main
        inert={inert}
        className={
          align === "center"
            ? "flex flex-1 flex-col items-center justify-center px-6 pt-2.5 pb-6"
            : "flex flex-1 flex-col items-center px-6 pt-2.5 pb-6"
        }
      >
        {children}
      </main>
      {overlay}
    </div>
  );
}
