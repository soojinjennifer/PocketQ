import { useStorageWithdrawal } from "./useStorageWithdrawal";
import { useOverseasConsentStatus } from "./useOverseasConsentStatus";
import { useWithdrawAiProcessing } from "./useWithdrawAiProcessing";

/**
 * 해외 서버 이용 동의 관리 화면(`/settings/overseas-consent`) 상태 묶음 — 상태 조회 + AI 처리 철회 + 서버 저장 철회(= 계정 삭제).
 * page는 이 값을 카드(`OverseasConsentManageCard`)와 팝업(`OverseasConsentManageDialogs`)에 넘기기만 한다.
 */
export function useOverseasConsentManage() {
  const status = useOverseasConsentStatus();
  const ai = useWithdrawAiProcessing({ onWithdrawn: status.refresh });
  const storage = useStorageWithdrawal();
  return { status, ai, storage };
}

export type OverseasConsentManage = ReturnType<typeof useOverseasConsentManage>;
