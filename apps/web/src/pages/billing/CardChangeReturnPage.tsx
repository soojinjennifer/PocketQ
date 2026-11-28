import { useCardChangeReturn, type CardChangeReturnMode } from "../../features/billing/useCardChangeReturn";
import { LoadingMark } from "../../shared/ui/loading-mark/LoadingMark";
import { AppPageShell } from "../../shared/ui/page-shell/AppPageShell";

interface CardChangeReturnPageProps {
  mode: CardChangeReturnMode;
}

/**
 * `/billing/card/success|fail`(카드 변경 복귀). 조립만 한다 — confirm 1회·결과 이동은 `useCardChangeReturn`.
 * 확인하는 동안은 2단계 처리 중 화면처럼 `LoadingMark`만 가운데(문구 없음, DN-13). 결과는 `/billing/manage`의 8E/8F 모달.
 */
export function CardChangeReturnPage({ mode }: CardChangeReturnPageProps) {
  useCardChangeReturn(mode);
  return (
    <AppPageShell header="back" back={{ to: "/settings", label: "설정" }} align="center">
      <LoadingMark size={115} />
    </AppPageShell>
  );
}
