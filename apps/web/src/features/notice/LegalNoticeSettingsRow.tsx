import { MenuRow } from "../../shared/ui/menu-row/MenuRow";
import { usePublishedLegalNotice } from "./useLegalNotice";

/**
 * 설정 메뉴 행(Figma `595:1571`) — "약관·개인정보처리방침 개정 안내" + 값(`settingsValue`) + 쉐브론, 비교 페이지를 새 탭으로 연다
 * (`MenuRow href`). 계정 카드의 첫 행. 고지 노출을 시작한 뒤에만 보이고, 배너 기간이 끝나도 남는다.
 */
export function LegalNoticeSettingsRow() {
  const notice = usePublishedLegalNotice();
  if (!notice) return null;
  return <MenuRow label={notice.settingsLabel} value={notice.settingsValue} href={notice.detailsHref} />;
}
