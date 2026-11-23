import { useParams } from "react-router";
import {
  GuardianRevokeConfirmModal,
  GuardianRevokeView,
} from "../../features/guardian-consent/GuardianRevokeView";
import { useGuardianRevoke } from "../../features/guardian-consent/useGuardianRevoke";
import { PublicPageShell } from "../../shared/ui/page-shell/PublicPageShell";

/** `/guardian-consent/revoke/:token`(:token = 철회 토큰, 로그인 없음, ViewportGuard 밖). Figma `490:343`. 조립만 한다. */
export function GuardianRevokePage() {
  const { token = "" } = useParams();
  const flow = useGuardianRevoke(token);
  return (
    <PublicPageShell
      inert={flow.state.kind === "confirming"}
      overlay={<GuardianRevokeConfirmModal flow={flow} />}
    >
      <GuardianRevokeView flow={flow} />
    </PublicPageShell>
  );
}
