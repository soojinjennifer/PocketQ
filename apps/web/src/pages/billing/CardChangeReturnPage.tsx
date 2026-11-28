import { useCardChangeReturn, type CardChangeReturnMode } from "../../features/billing/useCardChangeReturn";
import { LoadingMark } from "../../shared/ui/loading-mark/LoadingMark";
import { AppPageShell } from "../../shared/ui/page-shell/AppPageShell";
import { FLOW_CARD } from "../../shared/ui/page-shell/layoutStyles";
import { ScreenTitle } from "../../shared/ui/screen-title/ScreenTitle";

/** 카드 변경 복귀 처리 중 문구(3-2 D-3, 오너 확정). */
const CARD_CHANGE_PROCESSING_LABEL = "카드 정보를 확인하고 있어요";

interface CardChangeReturnPageProps {
  mode: CardChangeReturnMode;
}

/**
 * `/billing/card/success|fail`(카드 변경 복귀). 조립만 한다 — confirm 1회·결과 이동은 `useCardChangeReturn`.
 * 확인하는 동안은 2단계 결제 처리 중 화면(`PaymentResultView` processing)과 같은 구조 — `LoadingMark`(알림 끔) 아래 가운데
 * 제목 한 줄, 알림은 컨테이너 한 곳(`role="status"`)에서만. 최대 120초 대기라 문구를 보인다(DN-13 갱신, 3-2 D-3 오너 확정).
 * 간격은 `PanelCard form`과 같은 gap-4(space/16). 결과는 `/billing/manage`의 8E/8F 모달.
 */
export function CardChangeReturnPage({ mode }: CardChangeReturnPageProps) {
  useCardChangeReturn(mode);
  return (
    <AppPageShell header="back" back={{ to: "/settings", label: "설정" }} align="center">
      <div role="status" aria-live="polite" className={`${FLOW_CARD} flex flex-col items-center gap-4 text-center`}>
        <LoadingMark size={115} announce={false} />
        <ScreenTitle align="center" title={CARD_CHANGE_PROCESSING_LABEL} />
      </div>
    </AppPageShell>
  );
}
