import { AiWithdrawConfirmModal } from "./AiWithdrawConfirmModal";
import { StorageWithdrawDialog } from "./StorageWithdrawDialog";
import type { OverseasConsentManage } from "./useOverseasConsentManage";

/** 관리 화면 팝업 자리(`ModalScope` overlay). 한 번에 하나만 열린다. */
export function OverseasConsentManageDialogs({ manage }: { manage: OverseasConsentManage }) {
  const { ai, storage } = manage;
  if (ai.confirmOpen) return <AiWithdrawConfirmModal onConfirm={() => void ai.confirm()} onCancel={ai.cancel} />;
  if (storage.state.kind !== "closed") {
    return <StorageWithdrawDialog state={storage.state} onClose={storage.close} onConfirm={() => void storage.confirm()} />;
  }
  return null;
}
