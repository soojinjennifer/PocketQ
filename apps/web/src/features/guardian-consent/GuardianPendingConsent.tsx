import type { GuardianConsentView } from "shared-types";
import { WIDE_CONTENT } from "../../shared/ui/page-shell/layoutStyles";
import { GuardianDecisionForm } from "./GuardianDecisionForm";
import { GuardianIdentityCard } from "./GuardianIdentityCard";
import { GuardianTermsCard } from "./GuardianTermsCard";
import { useGuardianIdentity } from "./useGuardianIdentity";

interface GuardianPendingConsentProps {
  token: string;
  view: GuardianConsentView;
  deciding: boolean;
  error: string | null;
  onDecide: (decision: "approve" | "decline", guardianNameConfirm: string) => void;
  onStale: () => void;
}

/** 동의 대기 화면(6A, 충전 L4-6·L4-8) — 결제 조건 → (본인확인이 필요하면) 본인확인 → 동의. */
export function GuardianPendingConsent({ token, view, deciding, error, onDecide, onStale }: GuardianPendingConsentProps) {
  const required = view.identity?.required === true;
  const { state, start } = useGuardianIdentity(token, { verified: view.identity?.verified === true, onStale });
  return (
    <div className={`${WIDE_CONTENT} flex flex-col gap-4`}>
      <GuardianTermsCard view={view} />
      {required ? <GuardianIdentityCard state={state} onStart={() => void start()} /> : null}
      <GuardianDecisionForm
        minorContractNotice={view.minorContractNotice}
        deciding={deciding}
        error={error}
        identity={required ? { verified: state.kind === "verified" } : null}
        onDecide={onDecide}
      />
    </div>
  );
}
