import { useParams } from "react-router";
import { GuardianDecisionForm } from "../../features/guardian-consent/GuardianDecisionForm";
import { GuardianResultView } from "../../features/guardian-consent/GuardianResultView";
import { GuardianTermsCard } from "../../features/guardian-consent/GuardianTermsCard";
import { useGuardianConsent } from "../../features/guardian-consent/useGuardianConsent";
import { Button } from "../../shared/ui/button/Button";
import { LoadingMark } from "../../shared/ui/loading-mark/LoadingMark";
import { PILL_TOUCH, TWO_COLUMN_EQUAL } from "../../shared/ui/page-shell/layoutStyles";
import { PublicPageShell } from "../../shared/ui/page-shell/PublicPageShell";

/**
 * `/guardian-consent/:token`(로그인 없음, ViewportGuard 밖 — 휴대폰 허용, Q-O2). Figma `490:264`(유력, 2026-11-29 재매핑)(동의), `507:3201`/`490:329`(결과).
 * 조립만 한다. 두 칸(결제 조건 → 동의) 그리드는 넓은 화면에서만 나란히, 휴대폰은 위아래.
 */
export function GuardianConsentPage() {
  const { token = "" } = useParams();
  const { state, reload, decide, deciding, decisionError } = useGuardianConsent(token);

  return (
    <PublicPageShell>
      {state.kind === "loading" ? <LoadingMark label="동의 요청을 불러오는 중" /> : null}
      {state.kind === "error" ? (
        <GuardianResultView
          result="unreachable"
          action={
            <Button variant="pill-glass" className={PILL_TOUCH} onClick={reload}>
              다시 불러오기
            </Button>
          }
        />
      ) : null}
      {state.kind === "result" ? (
        <GuardianResultView result={state.result} studentNickname={state.studentNickname} />
      ) : null}
      {state.kind === "pending" ? (
        <div className={TWO_COLUMN_EQUAL}>
          <GuardianTermsCard view={state.view} />
          <GuardianDecisionForm
            minorContractNotice={state.view.minorContractNotice}
            deciding={deciding}
            error={decisionError}
            onDecide={(decision, name) => void decide(decision, name)}
          />
        </div>
      ) : null}
    </PublicPageShell>
  );
}
