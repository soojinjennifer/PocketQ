import { OverseasConsentForm } from "../../features/overseas-consent/OverseasConsentForm";
import { OVERSEAS_CONSENT_COPY } from "../../features/overseas-consent/overseasConsentCopy";
import { AppPageShell } from "../../shared/ui/page-shell/AppPageShell";
import { TitledPage } from "../../shared/ui/page-shell/TitledPage";

/**
 * `/consent/overseas`(로그인 필요) — 기존 회원 국외 이전 동의(12/22 안내 메일의 동의 링크). 조립만 한다.
 * 결정 필요: Figma 프레임 없음. 헤더는 설정 화면과 같은 로고 + "‹ 마이페이지", 본문은 결제 영역 Title 1 틀(`TitledPage` 720).
 */
export function OverseasConsentPage() {
  return (
    <AppPageShell header="back" back={{ to: "/mypage", label: "마이페이지" }} align="top">
      <TitledPage title={OVERSEAS_CONSENT_COPY.pageTitle} width="history">
        <OverseasConsentForm />
      </TitledPage>
    </AppPageShell>
  );
}
