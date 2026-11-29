import { useNavigate } from "react-router";
import { Button } from "../../shared/ui/button/Button";
import { PILL_TOUCH } from "../../shared/ui/page-shell/layoutStyles";
import { formatWon } from "../../shared/lib/format/billingFormat";
import { useCheckoutPreview } from "./useCheckoutPreview";

/**
 * 무료 이용 종료 배너의 구독 버튼(L1 §4.1 "월 27,000원으로 시작하기", Figma `488:4` 배치 — 구 표기 `488:64`는 없는 노드). 금액은 서버(plans) 값이다 —
 * 미리보기가 열려 있을 때만 그린다(닫힘·조회 실패면 버튼 없음, Q-O1). 누르면 `/billing/subscribe`.
 */
export function SubscribeCta() {
  const navigate = useNavigate();
  const { state } = useCheckoutPreview();
  if (state.kind !== "ready" || !state.preview.available) return null;
  return (
    <Button
      variant="pill-primary"
      className={PILL_TOUCH}
      onClick={() => void navigate("/billing/subscribe")}
    >
      월 {formatWon(state.preview.plan.amount)}원으로 시작하기
    </Button>
  );
}
