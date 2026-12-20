import { CreditReturnOverlay } from "../../features/billing/credits/CreditReturnOverlay";
import {
  useCreditCheckoutReturn,
  type CreditReturnMode,
} from "../../features/billing/credits/useCreditCheckoutReturn";
import { AppPageShell } from "../../shared/ui/page-shell/AppPageShell";
import { TitledPage } from "../../shared/ui/page-shell/TitledPage";

interface CreditCheckoutReturnPageProps {
  mode: CreditReturnMode;
}

/**
 * `/billing/credits/success|fail`(BILL-12C — Figma 없음, 7A/7B/7C 틀 임시). 조립만 한다 — confirm 1회·abort·주문 재확인은
 * `useCreditCheckoutReturn`. 게이트 없음(결제 도중 스위치가 닫히면 서버가 403 → 실패 팝업). 배경은 12B 틀(제목만, `inert`)이고
 * 처리 중·성공·실패·취소된 결제는 모두 그 위 팝업이다. 미리보기는 다시 불러오지 않는다.
 */
export function CreditCheckoutReturnPage({ mode }: CreditCheckoutReturnPageProps) {
  const { state, returnTo, back, orderId, recheck } = useCreditCheckoutReturn(mode);

  return (
    <AppPageShell
      header="back"
      back={back}
      align="top"
      inert
      overlay={<CreditReturnOverlay state={state} returnTo={returnTo} orderId={orderId} onRecheck={recheck} />}
    >
      <TitledPage title="크레딧 충전" sectionTitle="충전권" width="credit" />
    </AppPageShell>
  );
}
