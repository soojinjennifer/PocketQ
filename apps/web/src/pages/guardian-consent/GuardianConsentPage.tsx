import { useParams } from "react-router";
import { GuardianConsentResult } from "../../features/guardian-consent/GuardianConsentResult";
import { GuardianDecisionForm } from "../../features/guardian-consent/GuardianDecisionForm";
import { GuardianResultView } from "../../features/guardian-consent/GuardianResultView";
import { GuardianRevokeConfirmModal } from "../../features/guardian-consent/GuardianRevokeView";
import { GuardianTermsCard } from "../../features/guardian-consent/GuardianTermsCard";
import { useGuardianConsent } from "../../features/guardian-consent/useGuardianConsent";
import { Button } from "../../shared/ui/button/Button";
import { LoadingMark } from "../../shared/ui/loading-mark/LoadingMark";
import { PILL_TOUCH, WIDE_CONTENT } from "../../shared/ui/page-shell/layoutStyles";
import { PublicPageShell } from "../../shared/ui/page-shell/PublicPageShell";

/**
 * `/guardian-consent/:token`(로그인 없음, ViewportGuard 밖 — 휴대폰 허용, Q-O2). Figma BILL-6A `490:264`(동의),
 * 6B `507:3201`/6C `490:329`(결과), 6B 안 철회 결과는 6D `490:349`와 같은 화면.
 * 조립만 한다. 6A는 결제 조건 카드 아래 동의 카드(모든 폭에서 세로 쌓기, P-1) — 위쪽 정렬. 그 밖(불러오는 중·결과·조회 실패)은
 * 세로 가운데(Figma 결과 프레임, 오너 확정 2026-12-09). 6B 철회 확인 모달 동안 배경 inert.
 */
export function GuardianConsentPage() {
  const { token = "" } = useParams();
  const { state, reload, decide, deciding, decisionError, revokeFlow, canRevokeHere } =
    useGuardianConsent(token);

  return (
    <PublicPageShell
      align={state.kind === "pending" ? "top" : "center"}
      inert={revokeFlow.state.kind === "confirming"}
      overlay={<GuardianRevokeConfirmModal flow={revokeFlow} />}
    >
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
        <GuardianConsentResult state={state} revokeFlow={revokeFlow} canRevokeHere={canRevokeHere} />
      ) : null}
      {state.kind === "pending" ? (
        <div className={`${WIDE_CONTENT} flex flex-col gap-4`}>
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
