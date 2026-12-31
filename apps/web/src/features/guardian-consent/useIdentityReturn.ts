import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { completeGuardianIdentity } from "../../shared/api/guardianConsent";
import { identityFailureOf } from "./identityErrors";

/** 서버가 만든 본인인증 id 모양. 다르면 서버를 부르지 않는다. */
const IDENTITY_ID_PATTERN = /^gv_[0-9a-f]{32}$/;

export type IdentityReturnState = "checking" | "verified" | "notAdult" | "nameMismatch" | "failed";

/** 휴대폰 본인인증 복귀(`?identityVerificationId=…&code=…`). `code`가 있으면 인증이 끝나지 않은 것. 확인은 한 번만 보낸다. */
export function useIdentityReturn(): IdentityReturnState {
  const [searchParams] = useSearchParams();
  const id = searchParams.get("identityVerificationId") ?? "";
  const runnable = IDENTITY_ID_PATTERN.test(id) && !searchParams.has("code");
  const [state, setState] = useState<IdentityReturnState>(runnable ? "checking" : "failed");
  const startedRef = useRef(false);

  useEffect(() => {
    if (!runnable || startedRef.current) return;
    startedRef.current = true;
    completeGuardianIdentity(id).then(
      () => setState("verified"),
      (error: unknown) => {
        const failure = identityFailureOf(error);
        setState(failure === "verified" || failure === "notAdult" || failure === "nameMismatch" ? failure : "failed");
      },
    );
  }, [id, runnable]);

  return state;
}
