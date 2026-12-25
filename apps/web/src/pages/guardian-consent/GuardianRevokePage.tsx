import { useParams, useSearchParams } from "react-router";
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
  // 충전 동의 메일의 철회 링크에는 `?for=credit`이 붙는다 — 누르기 전 안내 문구만 고른다(권한은 토큰, 결과 문구는 서버 응답 scope).
  const [searchParams] = useSearchParams();
  const credit = searchParams.get("for") === "credit";
  const flow = useGuardianRevoke(token);
  return (
    <PublicPageShell
      align="center"
      inert={flow.state.kind === "confirming"}
      overlay={<GuardianRevokeConfirmModal flow={flow} credit={credit} />}
    >
      <GuardianRevokeView flow={flow} credit={credit} />
    </PublicPageShell>
  );
}
