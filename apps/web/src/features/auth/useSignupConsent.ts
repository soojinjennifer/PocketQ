import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { ACCOUNT_DELETED_LOGIN_STATE, markLoginNotice } from "../../shared/lib/navigation/loginNotice";
import { deleteUnconsentedAccount } from "../../shared/api/deleteUnconsentedAccount";
import { supabase } from "../../shared/lib/supabase/client";
import { clearPendingSignupConsent, readPendingSignupConsent, type PendingSignupConsent } from "./pendingSignupConsent";
import {
  buildSignupConsentMetadata,
  EMPTY_CONSENT_STATE,
  isConsentComplete,
  isRevisedConsentVersion,
  isSignupConsentCurrent,
  overseasAiChoiceOf,
  type ConsentState,
} from "./signupConsent";
import { useConsentPolicyVersion } from "./useConsentPolicyVersion";

export const CONSENT_SAVE_FAILED_MESSAGE = "동의 내용을 저장하지 못했어요. 다시 시도해 주세요";
export const ACCOUNT_DELETE_FAILED_MESSAGE = "계정 정보를 삭제하지 못했어요. 잠시 후 다시 시도해 주세요";
export const ALREADY_CONSENTED_MESSAGE = "이미 동의가 완료된 계정이에요";

/** 게이트 위에 뜨는 팝업: 만 14세 미만 안내(G2b) / 개정본 "동의하지 않고 나가기" 확인(D-13). */
export type ConsentGateDialog = "none" | "under-age" | "decline-confirm";

interface UseSignupConsentOptions {
  /**
   * 저장 전 `user_metadata`. `updateUser`는 최상위 키를 통째로 바꾸므로 이전 이력(`consent_history`)을 이어 붙이려고 읽는다.
   */
  currentMetadata: unknown;
  /**
   * 저장 응답(`updateUser`의 `data.user`)으로 동의가 확인되면 호출한다(R5). `USER_UPDATED` 이벤트가
   * 늦게 오더라도 게이트가 원래 화면으로 넘어가게 하기 위한 경로다.
   */
  onConsented: (userId: string) => void;
  /** 기록 시각(기록할 버전도 처음 그릴 때의 이 시각으로 정한다). 테스트가 시행 시각 경계를 고정할 때만 넘긴다. */
  now?: () => Date;
}

/**
 * 가입 동의 게이트 로직(PRD AUTH-11, `docs/prd/L1_AUTH.md` §3·§4). 일괄 재동의는 두지 않는다(`docs/legal/POLICY_2026-12.md` §5).
 * - `policyVersion`: 화면이 보여 주고 기록할 동의 버전(처음 그릴 때 정한다).
 * - `updateConsent`: 선택을 바꾼다. 만 14세 미만을 새로 고르면 안내 팝업을 연다(1/15 AUTH-13 전, 저장 0).
 * - `submit`: 만 14세 이상 + 두 항목이면 `user_metadata`에 동의 기록과 이력을 저장한다.
 * - `deleteAndLeave`: 동의가 유효하지 않은 계정을 서버에서 지우고, 로컬 세션을 정리한 뒤 `/login`으로 이동한다.
 *   진행 중 재호출은 무시한다. 실패하면 팝업을 닫고 오류를 표시한다(포커스 복귀는 화면 책임).
 * - `requestDecline`: 개정본(2026-12-30~)이면 "동의하지 않고 나가기" 확인 팝업을 연다(확인 = `confirmDecline` → 팝업을 닫고 계정 삭제, D-13).
 *   구버전은 `false`를 돌려주고 화면이 기존대로 로그아웃한다(X-8).
 * - 사전 동의(A안): 소셜 버튼 앞에서 받은 동의(`pendingSignupConsent`)가 이 탭에 있으면 마운트 때 그 내용으로 바로 저장한다
 *   (`applyingPending` 동안 화면은 게이트 대신 진행 표시). 실패하면 사전 동의를 버리고 게이트에서 다시 묻는다.
 */
export function useSignupConsent({
  currentMetadata,
  onConsented,
  now = () => new Date(),
}: UseSignupConsentOptions) {
  const navigate = useNavigate();
  const policyVersion = useConsentPolicyVersion(now);
  const [consent, setConsent] = useState<ConsentState>(EMPTY_CONSENT_STATE);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [dialog, setDialog] = useState<ConsentGateDialog>("none");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // 사전 동의는 처음 그릴 때 한 번만 읽는다(읽은 뒤 저장소에서 지운다).
  const [pending] = useState<PendingSignupConsent | null>(() => readPendingSignupConsent(now()));
  const [applyingPending, setApplyingPending] = useState(pending !== null);
  // 상태 갱신은 다음 렌더에야 보이므로, 같은 틱의 연속 클릭을 막는 가드는 ref로 둔다.
  const deleteInFlightRef = useRef(false);
  const submitInFlightRef = useRef(false);
  const pendingStartedRef = useRef(false);

  const isComplete = isConsentComplete(consent, policyVersion);
  const isBusy = isSubmitting || isDeleting || applyingPending;

  useEffect(() => {
    if (!pending || pendingStartedRef.current) return;
    pendingStartedRef.current = true;
    clearPendingSignupConsent();
    const metadata = buildSignupConsentMetadata(
      new Date(pending.agreedAt),
      "register",
      currentMetadata,
      pending.policyVersion,
      pending.overseasAi,
    );
    void supabase.auth.updateUser({ data: metadata }).then(({ data, error }) => {
      if (!error && isSignupConsentCurrent(data.user)) {
        onConsented(data.user.id);
        return;
      }
      setApplyingPending(false);
      setErrorMessage(CONSENT_SAVE_FAILED_MESSAGE);
    });
  }, [pending, currentMetadata, onConsented]);

  const updateConsent = useCallback(
    (next: ConsentState) => {
      if (next.ageBand === "under_14" && consent.ageBand !== "under_14") {
        setErrorMessage(null);
        setDialog("under-age");
      }
      setConsent(next);
    },
    [consent.ageBand],
  );

  const submit = useCallback(async () => {
    if (!isConsentComplete(consent, policyVersion) || submitInFlightRef.current) {
      return;
    }
    submitInFlightRef.current = true;
    setErrorMessage(null);
    setIsSubmitting(true);
    const metadata = buildSignupConsentMetadata(
      now(),
      "gate",
      currentMetadata,
      policyVersion,
      isRevisedConsentVersion(policyVersion) ? overseasAiChoiceOf(consent) : undefined,
    );
    const { data, error } = await supabase.auth.updateUser({ data: metadata });
    submitInFlightRef.current = false;
    setIsSubmitting(false);
    if (error) {
      setErrorMessage(CONSENT_SAVE_FAILED_MESSAGE);
      return;
    }
    if (isSignupConsentCurrent(data.user)) {
      onConsented(data.user.id);
      return;
    }
    // 저장은 성공했다고 응답했지만 유효한 동의 기록이 보이지 않는다. 재시도를 안내한다.
    setErrorMessage(CONSENT_SAVE_FAILED_MESSAGE);
  }, [consent, currentMetadata, now, onConsented, policyVersion]);

  /** 팝업을 닫는다. 만 14세 미만 안내를 취소하면 연령 선택을 비워 다시 고르게 한다(L0 AUTH-11 "취소 = 연령 선택으로 돌아감"). */
  const closeDialog = useCallback(() => {
    if (deleteInFlightRef.current) {
      return;
    }
    if (dialog === "under-age") {
      setConsent((state) => ({ ...state, ageBand: null }));
    }
    setDialog("none");
  }, [dialog]);

  const deleteAndLeave = useCallback(async () => {
    if (deleteInFlightRef.current) {
      return;
    }
    deleteInFlightRef.current = true;
    setIsDeleting(true);
    try {
      const result = await deleteUnconsentedAccount();
      if (result === "already-consented") {
        deleteInFlightRef.current = false;
        setIsDeleting(false);
        setDialog("none");
        setConsent((state) => (state.ageBand === "under_14" ? { ...state, ageBand: null } : state));
        setErrorMessage(ALREADY_CONSENTED_MESSAGE);
        return;
      }
    } catch {
      deleteInFlightRef.current = false;
      setIsDeleting(false);
      setDialog("none");
      setConsent((state) => (state.ageBand === "under_14" ? { ...state, ageBand: null } : state));
      setErrorMessage(ACCOUNT_DELETE_FAILED_MESSAGE);
      return;
    }
    // 계정은 이미 지워졌다. `scope: "local"`은 다른 기기의 세션은 건드리지 않고 이 기기의 세션을 정리한다.
    // supabase-js는 이때도 `POST /logout?scope=local`을 보낸다. 404·401·403은 오류로 보지 않고, 그 밖의 오류여도
    // 로컬 세션은 지운다(auth-js `_signOut`). 그래서 삭제된 계정의 토큰이라 서버가 거부해도 이 기기는 로그아웃된다.
    markLoginNotice("account-deleted");
    await supabase.auth.signOut({ scope: "local" });
    // 로그인 화면이 "계정이 삭제됐어요"를 한 번 보인다(P2-2 — 개정본 "동의하지 않고 나가기"·만 14세 미만 삭제 모두).
    void navigate("/login", { replace: true, state: ACCOUNT_DELETED_LOGIN_STATE });
  }, [navigate]);

  /** "동의하지 않고 나가기". 개정본이면 확인 팝업을 열고 `true`, 구버전이면 아무것도 하지 않고 `false`(화면이 로그아웃한다). */
  const requestDecline = useCallback((): boolean => {
    if (!isRevisedConsentVersion(policyVersion)) {
      return false;
    }
    setErrorMessage(null);
    setDialog("decline-confirm");
    return true;
  }, [policyVersion]);

  /** 확인 팝업의 "삭제하고 나가기" — 팝업을 바로 닫고(Modal에 처리 중 표시 없음) 카드에서 진행을 보인 뒤 계정을 지운다. */
  const confirmDecline = useCallback(() => {
    setDialog("none");
    void deleteAndLeave();
  }, [deleteAndLeave]);

  return {
    policyVersion,
    applyingPending,
    requestDecline,
    confirmDecline,
    consent,
    updateConsent,
    isComplete,
    isSubmitting,
    isDeleting,
    isBusy,
    errorMessage,
    submit,
    dialog,
    closeDialog,
    deleteAndLeave,
  };
}
