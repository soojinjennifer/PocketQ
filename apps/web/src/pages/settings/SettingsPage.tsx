import { useAuthActions } from "../../features/auth/useAuthActions";
import { BillingSettingsSections } from "../../features/billing/BillingSettingsSections";
import { BackLink } from "../../shared/ui/back-link/BackLink";
import { MenuRow } from "../../shared/ui/menu-row/MenuRow";
import { AppPageShell } from "../../shared/ui/page-shell/AppPageShell";
import { ScreenTitle } from "../../shared/ui/screen-title/ScreenTitle";
import { SettingsSection } from "../../shared/ui/settings-section/SettingsSection";

/**
 * `/settings`(Figma `494:491`/`507:2958`/`507:3368` 요약부, Q-O10). 조립만 한다 — 구독·보호자 동의 섹션은 features/billing,
 * 로그아웃은 features/auth(feature 간 직접 참조 금지 → 이 page에서 조합).
 * 결제 Phase 3-1의 구독 관리·결제 내역·카드 변경 행(BILL-10C/10D)도 `BillingSettingsSections`가 그린다(헤더는 2단계 그대로, DN-1).
 */
export function SettingsPage() {
  const { signOut } = useAuthActions();
  return (
    <AppPageShell align="top">
      <div className="flex w-full max-w-[720px] flex-col gap-2">
        <BackLink to="/mypage" label="마이페이지" />
        <ScreenTitle title="설정" />
        <BillingSettingsSections />
        <SettingsSection title="계정">
          <MenuRow label="이용약관" href="/terms.html" />
          <MenuRow label="개인정보처리방침" href="/privacy.html" />
          <MenuRow label="로그아웃" onClick={() => void signOut()} />
        </SettingsSection>
      </div>
    </AppPageShell>
  );
}
