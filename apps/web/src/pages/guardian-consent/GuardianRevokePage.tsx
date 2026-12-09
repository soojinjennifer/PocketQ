import { useParams } from "react-router";
import {
  GuardianRevokeConfirmModal,
  GuardianRevokeView,
} from "../../features/guardian-consent/GuardianRevokeView";
import { useGuardianRevoke } from "../../features/guardian-consent/useGuardianRevoke";
import { PublicPageShell } from "../../shared/ui/page-shell/PublicPageShell";

/** `/guardian-consent/revoke/:token`(:token = 철회 토큰, 로그인 없음, ViewportGuard 밖). Figma `490:349`. 조립만 한다.
 * 철회 전 안내·철회 결과·잘못된 링크 모두 카드 하나라 세로 가운데(결과 프레임과 같게 — 철회 뒤 카드 위치가 튀지 않게, 오너 확정 2026-12-09). */
export function GuardianRevokePage() {
  const { token = "" } = useParams();
  const flow = useGuardianRevoke(token);
  return (
    <PublicPageShell
      align="center"
      inert={flow.state.kind === "confirming"}
      overlay={<GuardianRevokeConfirmModal flow={flow} />}
    >
      <GuardianRevokeView flow={flow} />
    </PublicPageShell>
  );
}
