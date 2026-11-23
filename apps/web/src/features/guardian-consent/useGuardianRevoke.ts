import { useCallback, useRef, useState } from "react";
import type { GuardianRevokeResponse } from "shared-types";
import { ApiError } from "../../shared/api/ApiError";
import { isNetworkError } from "../../shared/api/NetworkError";
import { revokeGuardianConsent } from "../../shared/api/guardianConsent";

export type GuardianRevokeState =
  | { kind: "idle" }
  | { kind: "confirming" }
  | { kind: "revoking" }
  | { kind: "revoked"; response: GuardianRevokeResponse | null }
  | { kind: "invalid" }
  | { kind: "error"; message: string };

/**
 * 보호자 동의 철회(`/guardian-consent/revoke/:token`, :token = 철회 토큰 — 동의 완료 메일로만 받는다).
 * 확인 모달(D-6) 뒤 한 번만 보낸다. 이미 철회 409 → 철회 완료 화면, 없음 404 → 링크 안내.
 */
export function useGuardianRevoke(revokeToken: string) {
  const [state, setState] = useState<GuardianRevokeState>({ kind: "idle" });
  const inFlightRef = useRef(false);

  const askConfirm = useCallback(() => setState({ kind: "confirming" }), []);
  const cancelConfirm = useCallback(() => setState({ kind: "idle" }), []);

  const revoke = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setState({ kind: "revoking" });
    try {
      const response = await revokeGuardianConsent(revokeToken);
      setState({ kind: "revoked", response });
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.status === 409 &&
        error.details?.["state"] === "revoked"
      )
        setState({ kind: "revoked", response: null });
      else if (
        error instanceof ApiError &&
        (error.code === "guardian_token_invalid" || error.code === "guardian_token_expired")
      )
        setState({ kind: "invalid" });
      else if (error instanceof ApiError) setState({ kind: "error", message: error.message });
      else
        setState({
          kind: "error",
          message: isNetworkError(error)
            ? "인터넷 연결을 확인하고 다시 시도해 주세요."
            : "잠시 후 다시 시도해 주세요.",
        });
    } finally {
      inFlightRef.current = false;
    }
  }, [revokeToken]);

  return { state, askConfirm, cancelConfirm, revoke };
}
