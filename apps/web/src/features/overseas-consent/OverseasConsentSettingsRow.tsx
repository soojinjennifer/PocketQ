import { MenuRow } from "../../shared/ui/menu-row/MenuRow";
import { overseasSettingsValue } from "./overseasConsentStatus";
import { OVERSEAS_MANAGE_COPY } from "./overseasConsentManageCopy";
import { useOverseasConsentStatus } from "./useOverseasConsentStatus";

/** 해외 서버 이용 동의 관리 화면 경로. */
export const OVERSEAS_CONSENT_MANAGE_PATH = "/settings/overseas-consent";

/**
 * 설정 계정 카드의 "해외 서버 이용 동의" 행(Figma 메뉴 행 `595:1571` — 새 스타일 없음). 값은 동의 상태(모두 동의 / AI 미동의 / 동의 필요).
 * 불러오는 중·실패면 값 없이 그린다(행 높이 불변) — 이동은 언제나 된다(관리 화면이 오류를 보여 준다).
 */
export function OverseasConsentSettingsRow() {
  const { state } = useOverseasConsentStatus();
  const value = state.kind === "ready" ? overseasSettingsValue(state.status) : undefined;
  return (
    <MenuRow
      label={OVERSEAS_MANAGE_COPY.settingsLabel}
      value={value}
      to={OVERSEAS_CONSENT_MANAGE_PATH}
    />
  );
}
