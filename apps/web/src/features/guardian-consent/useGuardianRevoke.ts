import { useCallback, useEffect, useRef, useState } from "react";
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

interface GuardianRevokeOptions {
  /**
   * 철회 토큰을 더 쓸 수 없게 됐을 때(철회 완료·이미 철회 409·없음 404) 한 번 부른다 — 동의 화면(6B)이 메모리의
   * 토큰을 바로 지우는 데 쓴다(Q-16 A안, 보안 L-3).
   */
  onTokenSpent?: () => void;
}

/**
 * 보호자 동의 철회. :token = 철회 토큰 — 동의 완료 메일 링크(`/guardian-consent/revoke/:token`) 또는 승인 직후 응답의
 * `revokeToken`(동의 화면 6B, 메모리에만). 확인 모달(D-6) 뒤 한 번만 보낸다. 이미 철회 409 → 철회 완료 화면, 없음 404 → 링크 안내.
 */
export function useGuardianRevoke(revokeToken: string, options: GuardianRevokeOptions = {}) {
  const [state, setState] = useState<GuardianRevokeState>({ kind: "idle" });
  const inFlightRef = useRef(false);
  const onTokenSpentRef = useRef(options.onTokenSpent);
  useEffect(() => {
    onTokenSpentRef.current = options.onTokenSpent;
  }, [options.onTokenSpent]);

  const askConfirm = useCallback(() => setState({ kind: "confirming" }), []);
  const cancelConfirm = useCallback(() => setState({ kind: "idle" }), []);

  const revoke = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setState({ kind: "revoking" });
    try {
      const response = await revokeGuardianConsent(revokeToken);
      setState({ kind: "revoked", response });
      onTokenSpentRef.current?.();
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.status === 409 &&
        error.details?.["state"] === "revoked"
      ) {
        setState({ kind: "revoked", response: null });
        onTokenSpentRef.current?.();
      } else if (
        error instanceof ApiError &&
        (error.code === "guardian_token_invalid" || error.code === "guardian_token_expired")
      ) {
        setState({ kind: "invalid" });
        onTokenSpentRef.current?.();
      } else if (error instanceof ApiError) setState({ kind: "error", message: error.message });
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
