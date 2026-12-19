import { OverseasConsentForm } from "../../features/overseas-consent/OverseasConsentForm";
import { OVERSEAS_CONSENT_COPY } from "../../features/overseas-consent/overseasConsentCopy";
import { useOverseasConsentReturn } from "../../features/overseas-consent/useOverseasConsentReturn";
import { AppPageShell } from "../../shared/ui/page-shell/AppPageShell";
import { TitledPage } from "../../shared/ui/page-shell/TitledPage";

/**
 * `/consent/overseas`(로그인 필요) — 기존 회원 국외 이전 동의(12/22 안내 메일의 동의 링크). 조립만 한다.
 * 결정 필요: Figma 프레임 없음. 헤더는 설정 화면과 같은 로고 + "‹ {온 곳}"(관리 화면·풀이 화면에서 오면 그쪽, 기본 마이페이지 — P3-4),
 * 본문은 결제 영역 Title 1 틀(`TitledPage` 720).
 */
export function OverseasConsentPage() {
  const returnTo = useOverseasConsentReturn();
  return (
    <AppPageShell header="back" back={returnTo} align="top">
      <TitledPage title={OVERSEAS_CONSENT_COPY.pageTitle} width="history">
        <OverseasConsentForm returnTo={returnTo} />
      </TitledPage>
    </AppPageShell>
  );
}
