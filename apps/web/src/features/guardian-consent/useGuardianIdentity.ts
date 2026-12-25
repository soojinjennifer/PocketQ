import { useCallback, useRef, useState } from "react";
import { completeGuardianIdentity, startGuardianIdentity } from "../../shared/api/guardianConsent";
import { identityFailureOf, type IdentityFailure } from "./identityErrors";
import { requestIdentityVerification } from "./portoneSdk";

/** 휴대폰 본인인증이 돌아오는 주소(D3 — 동의 토큰을 싣지 않는다). */
export const IDENTITY_RETURN_PATH = "/guardian-consent/verify-return";

export type GuardianIdentityState =
  | { kind: "idle" }
  | { kind: "running" }
  | { kind: "verified" }
  | { kind: "failed"; reason: Exclude<IdentityFailure, "verified" | "stale"> };

interface GuardianIdentityOptions {
  /** 조회 때 이미 확인된 링크인지(휴대폰에서 돌아와 링크를 다시 연 경우). */
  verified: boolean;
  /** 링크가 만료·결정됐다 — 동의 요청을 다시 불러온다. */
  onStale: () => void;
}

/** 보호자 본인확인: 서버가 id를 발급 → 포트원 창 → 서버가 결과를 다시 조회해 확인. 화면은 이름·전화번호를 받지 않는다. */
export function useGuardianIdentity(token: string, { verified, onStale }: GuardianIdentityOptions) {
  const [state, setState] = useState<GuardianIdentityState>(verified ? { kind: "verified" } : { kind: "idle" });
  const inFlightRef = useRef(false);

  const start = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setState({ kind: "running" });
    try {
      const session = await startGuardianIdentity(token);
      const response = await requestIdentityVerification({
        storeId: session.storeId,
        channelKey: session.channelKey,
        identityVerificationId: session.identityVerificationId,
        redirectUrl: `${window.location.origin}${IDENTITY_RETURN_PATH}`,
      });
      if (response?.code !== undefined) {
        setState({ kind: "failed", reason: "failed" });
        return;
      }
      await completeGuardianIdentity(session.identityVerificationId);
      setState({ kind: "verified" });
    } catch (error) {
      const failure = identityFailureOf(error);
      if (failure === "verified") setState({ kind: "verified" });
      else if (failure === "stale") {
        setState({ kind: "idle" });
        onStale();
      } else setState({ kind: "failed", reason: failure });
    } finally {
      inFlightRef.current = false;
    }
  }, [onStale, token]);

  return { state, start };
}
