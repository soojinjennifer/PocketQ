import { Button } from "../../shared/ui/button/Button";
import { PanelCard } from "../../shared/ui/card/PanelCard";
import { InlineAlert } from "../../shared/ui/inline-alert/InlineAlert";
import { LoadingMark } from "../../shared/ui/loading-mark/LoadingMark";
import { CENTERED_PILL } from "../../shared/ui/page-shell/layoutStyles";

type ManageStatusViewProps =
  | { kind: "loading" }
  | { kind: "error"; message: string; onRetry: () => void };

/**
 * 구독 관리·결제 내역 화면의 로딩/오류(Figma 프레임 없음, 디자인 §3.3·DN-12) — 로딩은 `LoadingMark` 하나(카드 골격 없음),
 * 오류는 카드 하나에 서버 문구 InlineAlert + "다시 시도"(2단계 패턴).
 */
export function ManageStatusView(props: ManageStatusViewProps) {
  if (props.kind === "loading") return <LoadingMark size={115} />;
  return (
    <PanelCard variant="form" className="items-center text-center">
      <InlineAlert message={props.message} align="center" />
      <Button variant="pill-glass" className={CENTERED_PILL} onClick={props.onRetry}>
        다시 시도
      </Button>
    </PanelCard>
  );
}
