import { useCallback, useEffect, useRef, useState } from "react";
import type { GuardianConsentView, GuardianLinkState } from "shared-types";
import { ApiError } from "../../shared/api/ApiError";
import { isNetworkError } from "../../shared/api/NetworkError";
import { decideGuardianConsent, fetchGuardianConsentView } from "../../shared/api/guardianConsent";

/** 결과 화면 종류. invalid = 링크 없음(또는 결제 닫힘, 404). */
export type GuardianResultKind = GuardianLinkState | "invalid";

export type GuardianConsentPageState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "pending"; view: GuardianConsentView }
  | {
      kind: "result";
      result: GuardianResultKind;
      revokeAvailable?: boolean;
      /** 동의 화면에서 본 학생 닉네임(결과 문구용). */
      studentNickname?: string | null;
    };

const LINK_STATES: readonly GuardianLinkState[] = [
  "pending",
  "approved",
  "declined",
  "expired",
  "revoked",
];

function isLinkState(value: unknown): value is GuardianLinkState {
  return (LINK_STATES as readonly unknown[]).includes(value);
}

function stateDetail(error: ApiError): GuardianLinkState | null {
  const value = error.details?.["state"];
  return isLinkState(value) ? value : null;
}

function connectionMessage(error: unknown): string {
  return isNetworkError(error)
    ? "인터넷 연결을 확인하고 다시 시도해 주세요."
    : "잠시 후 다시 시도해 주세요.";
}

/**
 * 보호자 동의 화면(`/guardian-consent/:token`, 로그인 없음, L1 §4.5 4단계). 조회 → pending이면 조건·이름 확인 폼,
 * 아니면 결과 화면. 결정은 이름 재입력과 함께 보낸다(틀리면 남은 횟수, 5회째 만료 410).
 */
export function useGuardianConsent(token: string) {
  const [state, setState] = useState<GuardianConsentPageState>({ kind: "loading" });
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [deciding, setDeciding] = useState(false);
  const requestIdRef = useRef(0);
  const nicknameRef = useRef<string | null>(null);

  const load = useCallback(
    async (requestId: number) => {
      try {
        const view = await fetchGuardianConsentView(token);
        if (requestIdRef.current !== requestId) return;
        nicknameRef.current = view.studentNickname;
        setState(
          view.state === "pending"
            ? { kind: "pending", view }
            : { kind: "result", result: view.state },
        );
      } catch (error) {
        if (requestIdRef.current !== requestId) return;
        if (error instanceof ApiError && error.code === "guardian_token_invalid")
          setState({ kind: "result", result: "invalid" });
        else if (error instanceof ApiError && error.code === "guardian_token_expired")
          setState({ kind: "result", result: "expired" });
        else setState({ kind: "error", message: connectionMessage(error) });
      }
    },
    [token],
  );

  useEffect(() => {
    void load(++requestIdRef.current);
    return () => {
      requestIdRef.current += 1;
    };
  }, [load]);

  const reload = useCallback(() => {
    setState({ kind: "loading" });
    void load(++requestIdRef.current);
  }, [load]);

  const decide = useCallback(
    async (decision: "approve" | "decline", guardianNameConfirm: string) => {
      if (deciding) return;
      setDeciding(true);
      setDecisionError(null);
      try {
        const response = await decideGuardianConsent(token, { decision, guardianNameConfirm });
        setState({
          kind: "result",
          studentNickname: nicknameRef.current,
          result: response.state,
          revokeAvailable: response.revokeAvailable,
        });
      } catch (error) {
        if (error instanceof ApiError && error.code === "guardian_token_expired") {
          setState({ kind: "result", studentNickname: nicknameRef.current, result: "expired" });
        } else if (error instanceof ApiError && error.code === "guardian_token_invalid") {
          setState({ kind: "result", studentNickname: nicknameRef.current, result: "invalid" });
        } else if (
          error instanceof ApiError &&
          error.status === 409 &&
          stateDetail(error) !== null
        ) {
          setState({
            kind: "result",
            studentNickname: nicknameRef.current,
            result: stateDetail(error) ?? "invalid",
          });
        } else if (error instanceof ApiError && error.code === "validation_error") {
          const remaining = error.details?.["remainingAttempts"];
          setDecisionError(
            typeof remaining === "number"
              ? `${error.message} (남은 횟수 ${remaining}번)`
              : error.message,
          );
        } else {
          setDecisionError(error instanceof ApiError ? error.message : connectionMessage(error));
        }
      } finally {
        setDeciding(false);
      }
    },
    [deciding, token],
  );

  return { state, reload, decide, deciding, decisionError };
}
