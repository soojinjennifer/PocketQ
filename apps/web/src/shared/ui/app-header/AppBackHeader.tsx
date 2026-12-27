import { BackLink } from "../back-link/BackLink";
import { LogoHomeLink } from "../logo/LogoHomeLink";

interface AppBackHeaderProps {
  /** 뒤로 가기 대상(예: 구독 결제·결제 내역은 `/settings` "설정"). */
  back: { to: string; label: string };
  /** 모달이 열린 동안 배경을 `inert`로 만든다. */
  inert?: boolean;
}

/**
 * 결제 Phase 3 화면 헤더(Figma BILL-8A `507:3480`·BILL-11 `494:841` 헤더 행) — 로고(52) + 뒤로 가기 링크 한 행,
 * `px space/20`·`gap space/10`. NavTabBar는 없다(`AppHeader`와 다른 형태, DN-1). 위아래 여백은 `AppHeader`와 같게 둔다.
 */
export function AppBackHeader({ back, inert }: AppBackHeaderProps) {
  return (
    <header inert={inert} className="flex items-center gap-2.5 px-5 pt-6 pb-4">
      <LogoHomeLink />
      {/* BackLink는 `self-start`라 flex 행에서 위로 붙는다 — 블록 래퍼로 감싸 로고와 세로 가운데를 맞춘다. */}
      <div>
        <BackLink to={back.to} label={back.label} />
      </div>
    </header>
  );
}
