import { MenuRow } from "../../../shared/ui/menu-row/MenuRow";
import { creditChargePath } from "./creditChargeReturn";
import { creditBalanceLabel } from "./creditCheckoutRows";
import { CREDIT_HISTORY_PATH } from "./creditHistoryRows";
import { useCreditCheckoutPreview } from "./useCreditCheckoutPreview";

/**
 * 설정 "구독·결제" 섹션의 "크레딧 충전" 행(D-W9, Figma 없음 — `MenuRow label to value` 형태 그대로). 충전 미리보기가
 * `available:true`일 때만 그린다 — 크레딧 스위치가 꺼져 있거나 불러오는 중·실패면 아무것도 그리지 않아 설정 화면 DOM이 그대로다.
 * 값은 잔액 "N문제 · M크레딧"(서버 값, D-W2). 바로 아래 "크레딧 사용 내역" 행(11B, Figma 없음 — 같은 `MenuRow` 형태)이 붙는다.
 */
export function CreditSettingsRow() {
  const { state } = useCreditCheckoutPreview();
  if (state.kind !== "ready" || !state.preview.available) return null;
  return (
    <>
      <MenuRow label="크레딧 충전" to={creditChargePath("/settings")} value={creditBalanceLabel(state.preview.balance)} />
      <MenuRow label="크레딧 사용 내역" to={CREDIT_HISTORY_PATH} />
    </>
  );
}
