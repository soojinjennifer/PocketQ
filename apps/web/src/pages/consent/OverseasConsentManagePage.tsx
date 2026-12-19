import { OverseasConsentManageCard } from "../../features/overseas-consent/OverseasConsentManageCard";
import { OverseasConsentManageDialogs } from "../../features/overseas-consent/OverseasConsentManageDialogs";
import { OVERSEAS_MANAGE_COPY } from "../../features/overseas-consent/overseasConsentManageCopy";
import { useOverseasConsentManage } from "../../features/overseas-consent/useOverseasConsentManage";
import { ModalScope } from "../../shared/ui/modal-scope/ModalScope";
import { AppPageShell } from "../../shared/ui/page-shell/AppPageShell";
import { TitledPage } from "../../shared/ui/page-shell/TitledPage";

/**
 * `/settings/overseas-consent`(로그인 필요) — 해외 서버 이용 동의 관리·철회(정책 2026-12 P1b, 처리방침 v1.1 6번 "마이페이지에서 철회").
 * 조립만 한다. 헤더는 로고 + "‹ 설정", 본문은 `/consent/overseas`와 같은 `TitledPage` 720 틀. 팝업은 `ModalScope` overlay —
 * 열린 동안 헤더·본문이 `inert`이고 닫히면 연 버튼으로 초점이 돌아간다. 결정 필요: Figma 프레임 없음(X-1).
 */
export function OverseasConsentManagePage() {
  const manage = useOverseasConsentManage();
  return (
    <ModalScope overlay={<OverseasConsentManageDialogs manage={manage} />}>
      <AppPageShell header="back" back={{ to: "/settings", label: "설정" }} align="top">
        <TitledPage title={OVERSEAS_MANAGE_COPY.pageTitle} width="history">
          <OverseasConsentManageCard manage={manage} />
        </TitledPage>
      </AppPageShell>
    </ModalScope>
  );
}
