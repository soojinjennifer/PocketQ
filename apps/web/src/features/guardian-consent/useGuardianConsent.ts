import { useCallback, useEffect, useRef, useState } from "react";
import type { GuardianConsentView, GuardianLinkState } from "shared-types";
import { ApiError } from "../../shared/api/ApiError";
import { isNetworkError } from "../../shared/api/NetworkError";
import { decideGuardianConsent, fetchGuardianConsentView } from "../../shared/api/guardianConsent";
import { useGuardianRevoke } from "./useGuardianRevoke";

/** 결과 화면 종류. invalid = 링크 없음(또는 결제 닫힘, 404). */
export type GuardianResultKind = GuardianLinkState | "invalid";

export type GuardianConsentPageState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "pending"; view: GuardianConsentView }
  | {
      kind: "result";
      result: GuardianResultKind;
      /** 승인 응답의 "철회 링크 메일 발송 여부". false면 6B가 경고를 띄운다(조회로 연 결과에는 없다). */
      revokeAvailable?: boolean;
      /** 동의 화면에서 본 학생 닉네임(결과 문구용). */
      studentNickname?: string | null;
      /** 결정 전(또는 조회로) 받은 플랜 — 6B "동의한 조건" 행. */
      plan?: GuardianConsentView["plan"];
      /** 충전 동의일 때 그 충전 조건 — 결과 문구를 고르는 기준이기도 하다. */
      credit?: GuardianConsentView["credit"];
      /** 동의·거절 시각(6B 동의 일시·6C 처리 일시). 서버 값이 문자열일 때만. */
      decidedAt?: string;
      /** 철회 시각(조회로 연 6D 철회 일시). 서버 값이 문자열일 때만. */
      revokedAt?: string;
      /** 보호자의 결정(동의·거절·409·만료) 뒤 결과로 바뀌었다 — 화면이 제목으로 초점을 옮긴다. 조회로 연 결과는 없음. */
      afterDecision?: boolean;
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

/** 서버가 새 필드(S2)를 안 주거나 잘못된 타입이면 없는 것으로 본다 — 해당 행만 생략. */
function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function connectionMessage(error: unknown): string {
  return isNetworkError(error)
    ? "인터넷 연결을 확인하고 다시 시도해 주세요."
    : "잠시 후 다시 시도해 주세요.";
}

/**
 * 보호자 동의 화면(`/guardian-consent/:token`, 로그인 없음, L1 §4.5 4단계). 조회 → pending이면 조건·이름 확인 폼,
 * 아니면 결과 화면. 결정은 이름 재입력과 함께 보낸다(틀리면 남은 횟수, 5회째 만료 410).
 *
 * 승인 직후 응답의 `revokeToken`(Q-16 A안)은 이 훅의 React 상태(메모리)에만 둔다 — URL·라우터 state·storage·로그에 넣지 않고,
 * 화면에는 토큰 대신 `canRevokeHere`만 내보낸다. 철회가 끝나면(완료·409·404) 바로 null로 지운다. 새로고침하면 사라져
 * 6B는 메일 링크 안내로 바뀐다.
 */
export function useGuardianConsent(token: string) {
  const [state, setState] = useState<GuardianConsentPageState>({ kind: "loading" });
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [deciding, setDeciding] = useState(false);
  const [revokeToken, setRevokeToken] = useState<string | null>(null);
  const requestIdRef = useRef(0);
  const nicknameRef = useRef<string | null>(null);
  const planRef = useRef<GuardianConsentView["plan"] | undefined>(undefined);
  const creditRef = useRef<GuardianConsentView["credit"]>(undefined);
  const identityRequiredRef = useRef(false);
  const clearRevokeToken = useCallback(() => setRevokeToken(null), []);
  const revokeFlow = useGuardianRevoke(revokeToken ?? "", { onTokenSpent: clearRevokeToken });

  const load = useCallback(
    async (requestId: number) => {
      try {
        const view = await fetchGuardianConsentView(token);
        if (requestIdRef.current !== requestId) return;
        nicknameRef.current = view.studentNickname;
        planRef.current = view.plan;
        creditRef.current = view.credit;
        identityRequiredRef.current = view.identity?.required === true;
        setState(
          view.state === "pending"
            ? { kind: "pending", view }
            : {
                kind: "result",
                result: view.state,
                studentNickname: view.studentNickname,
                plan: view.plan,
                credit: view.credit,
                decidedAt: stringField(view.decidedAt),
                revokedAt: stringField(view.revokedAt),
              },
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
        const response = await decideGuardianConsent(token, {
          decision,
          guardianNameConfirm,
          // 본인확인이 필요한 승인은 법정대리인 체크를 한 뒤에만 버튼이 켜진다(D11).
          ...(decision === "approve" && identityRequiredRef.current ? { guardianRelationshipConfirmed: true as const } : {}),
        });
        setRevokeToken(response.state === "approved" ? (stringField(response.revokeToken) ?? null) : null);
        setState({
          kind: "result",
          afterDecision: true,
          studentNickname: nicknameRef.current,
          result: response.state,
          revokeAvailable:
            typeof response.revokeAvailable === "boolean" ? response.revokeAvailable : undefined,
          plan: planRef.current,
          credit: creditRef.current,
          decidedAt: stringField(response.decidedAt),
        });
      } catch (error) {
        if (error instanceof ApiError && error.code === "guardian_token_expired") {
          setState({ kind: "result", afterDecision: true, studentNickname: nicknameRef.current, result: "expired" });
        } else if (error instanceof ApiError && error.code === "guardian_token_invalid") {
          setState({ kind: "result", afterDecision: true, studentNickname: nicknameRef.current, result: "invalid" });
        } else if (
          error instanceof ApiError &&
          error.status === 409 &&
          stateDetail(error) !== null
        ) {
          setState({
            kind: "result",
            afterDecision: true,
            studentNickname: nicknameRef.current,
            result: stateDetail(error) ?? "invalid",
            plan: planRef.current,
            credit: creditRef.current,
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

  return {
    state,
    reload,
    decide,
    deciding,
    decisionError,
    /** 6B 안 철회(확인 모달·결과). 토큰은 훅 안에만 있다. */
    revokeFlow,
    /** 승인 직후 받은 철회 토큰이 메모리에 있는지 — 있으면 6B에 "동의 철회하기" 버튼. */
    canRevokeHere: revokeToken !== null,
  };
}
