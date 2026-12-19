import { useAuthActions } from "../../features/auth/useAuthActions";
import { BillingSettingsSections } from "../../features/billing/BillingSettingsSections";
import { LegalNoticeSettingsRow } from "../../features/notice/LegalNoticeSettingsRow";
import { AccountDeleteSettingsRow } from "../../features/overseas-consent/AccountDeleteSettingsRow";
import { OverseasConsentSettingsRow } from "../../features/overseas-consent/OverseasConsentSettingsRow";
import { StorageWithdrawOverlay } from "../../features/overseas-consent/StorageWithdrawDialog";
import { useStorageWithdrawal } from "../../features/overseas-consent/useStorageWithdrawal";
import { MenuRow } from "../../shared/ui/menu-row/MenuRow";
import { ModalScope } from "../../shared/ui/modal-scope/ModalScope";
import { AppPageShell } from "../../shared/ui/page-shell/AppPageShell";
import { PAGE_STACK } from "../../shared/ui/page-shell/layoutStyles";
import { ScreenTitle } from "../../shared/ui/screen-title/ScreenTitle";
import { SettingsSection } from "../../shared/ui/settings-section/SettingsSection";

/**
 * `/settings`(Figma BILL-10A `494:491` / 10B `507:2958` / 10C `507:3368` / 10D `494:698` / 10E `507:3667`, Q-O10). 조립만 한다 —
 * 구독·보호자 동의 섹션과 배치는 features/billing, 로그아웃은 features/auth(feature 간 직접 참조 금지 → 계정 섹션을 이 page에서
 * 만들어 `accountSection` 슬롯으로 넘긴다). 헤더는 로고 + "‹ 마이페이지" 한 행(탭 없음), 제목 Title 1 가운데(DN-1 해제, 2026-12-08).
 * "계정 삭제(탈퇴)"(2026-12-20)는 해외 서버 저장 철회와 같은 흐름 — 대화상자는 `ModalScope` overlay(배경 inert·초점 복귀).
 */
export function SettingsPage() {
  const { signOut } = useAuthActions();
  const accountDeletion = useStorageWithdrawal();
  return (
    <ModalScope overlay={<StorageWithdrawOverlay withdrawal={accountDeletion} purpose="account" />}>
      <AppPageShell header="back" back={{ to: "/mypage", label: "마이페이지" }} align="top">
        <div className={PAGE_STACK}>
          <ScreenTitle size="title1" align="center" title="설정" />
          <BillingSettingsSections
            accountSection={
              <SettingsSection title="계정">
                {/* NOTICE-1(Figma 595:1571): 개정 안내 행은 계정 카드의 첫 행(노출 시작 전에는 렌더링 없음). */}
                <LegalNoticeSettingsRow />
                {/* 정책 2026-12 P1b: 해외 서버 이용 동의 관리·철회(Figma 메뉴 행 `595:1571` 그대로, 행 프레임은 결정 필요 X-1). */}
                <OverseasConsentSettingsRow />
                <MenuRow label="이용약관" href="/terms.html" />
                <MenuRow label="개인정보처리방침" href="/privacy.html" />
                <MenuRow label="로그아웃" onClick={() => void signOut()} />
                <AccountDeleteSettingsRow withdrawal={accountDeletion} />
              </SettingsSection>
            }
          />
        </div>
      </AppPageShell>
    </ModalScope>
  );
}
