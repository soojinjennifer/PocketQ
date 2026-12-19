import { MenuRow } from "../../shared/ui/menu-row/MenuRow";
import { ACCOUNT_DELETE_ROW_LABEL } from "./overseasConsentManageCopy";
import type { StorageWithdrawal } from "./useStorageWithdrawal";

/**
 * 설정 계정 카드 "계정 삭제(탈퇴)" 행(2026-12-20 오너 결정). 누르면 해외 서버 저장 철회와 같은 삭제 흐름(`useStorageWithdrawal` —
 * 미리보기 → 막힘/확인 → 삭제 → `/login` 안내)을 연다. 대화상자는 page가 `StorageWithdrawOverlay purpose="account"`로 overlay에 둔다.
 * 결정 필요: Figma 행 프레임 없음(X-1, 모양은 메뉴 행 그대로).
 */
export function AccountDeleteSettingsRow({ withdrawal }: { withdrawal: StorageWithdrawal }) {
  return <MenuRow label={ACCOUNT_DELETE_ROW_LABEL} onClick={() => void withdrawal.open()} />;
}
