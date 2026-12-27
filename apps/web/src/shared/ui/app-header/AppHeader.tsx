import type { ReactNode, Ref } from "react";
import { useLocation, useNavigate } from "react-router";
import { LogoHomeLink } from "../logo/LogoHomeLink";
import { NavTabBar } from "../nav-tab-bar/NavTabBar";

export type AppTabId = "solve" | "mypage";

const APP_TABS: readonly { id: AppTabId; label: string; to: string }[] = [
  { id: "solve", label: "문제풀기", to: "/solve/pencilcanvas" },
  { id: "mypage", label: "마이페이지", to: "/mypage" },
];

interface AppHeaderProps {
  activeId: AppTabId;
  /** 오른쪽 위 슬롯(MyPage 설정 버튼, Figma `488:4`). */
  trailing?: ReactNode;
  /** 오버레이가 열린 동안 배경을 `inert`로 만든다(MyPage 상세 오버레이·결제 결과 모달). */
  inert?: boolean;
  ref?: Ref<HTMLElement>;
}

/**
 * MyPage·설정·구독 신청·결제 결과 화면이 공유하는 상단 헤더 — 왼쪽 위 로고, 가운데 문제풀기/마이페이지 탭(결제 Phase 2 P3,
 * 기존 MyPage 헤더 마크업 그대로). 탭을 누르면 현재 경로와 다를 때만 해당 화면으로 이동한다(MyPage에서 "마이페이지"는 그대로).
 */
export function AppHeader({ activeId, trailing, inert, ref }: AppHeaderProps) {
  const navigate = useNavigate();
  const { pathname } = useLocation();

  return (
    <header
      ref={ref}
      inert={inert}
      className="relative flex items-center justify-center px-6 pt-6 pb-4"
    >
      <div className="absolute top-6 left-6">
        <LogoHomeLink />
      </div>
      {trailing ? (
        <div className="absolute top-6 right-6 flex h-[52px] items-center">{trailing}</div>
      ) : null}
      <NavTabBar
        items={[...APP_TABS]}
        activeId={activeId}
        onSelect={(id) => {
          const tab = APP_TABS.find((item) => item.id === id);
          if (tab && tab.to !== pathname) void navigate(tab.to);
        }}
      />
    </header>
  );
}
