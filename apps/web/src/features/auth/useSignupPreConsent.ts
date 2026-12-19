import { useCallback, useRef, useState } from "react";
import {
  EMPTY_CONSENT_STATE,
  isConsentComplete,
  isRevisedConsentVersion,
  overseasAiChoiceOf,
  type ConsentState,
} from "./signupConsent";
import { startOAuthSignIn, type AuthActionResult, type OAuthProvider } from "./startOAuthSignIn";
import { useConsentPolicyVersion } from "./useConsentPolicyVersion";

interface UseSignupPreConsentOptions {
  /** 판정 시각. 테스트가 시행 시각 경계를 고정할 때만 넘긴다. */
  now?: () => Date;
}

/**
 * 랜딩 "시작하기" 소셜 버튼 앞 사전 동의(A안, 오너 결정 D-11). 라우터에 의존하지 않는다(랜딩 `/home.html`은 라우터가 없다).
 * - `start(provider)`: 구버전(2026-10-29)이면 지금처럼 바로 OAuth를 시작한다(동의는 복귀 뒤 게이트). 개정본(2026-12-30~)이면
 *   사전 동의 대화상자를 연다(`provider`가 열린 공급자).
 * - `submit`: 동의가 끝났으면 동의 내용을 이 탭에 두고 OAuth를 시작한다(`startOAuthSignIn` `pendingConsent`) — 복귀 뒤 게이트가 동의 기록
 *   없는 새 계정에만 저장한다. 기존 회원이 이 단계를 지나도 그 계정의 동의 기록은 바뀌지 않는다(X-16).
 * - 만 14세 미만을 고르면 안내(`underAge`)를 띄운다. 확인하면 연령 선택을 비운다.
 */
export function useSignupPreConsent({ now = () => new Date() }: UseSignupPreConsentOptions = {}) {
  const policyVersion = useConsentPolicyVersion(now);
  const [provider, setProvider] = useState<OAuthProvider | null>(null);
  const [consent, setConsentState] = useState<ConsentState>(EMPTY_CONSENT_STATE);
  const [isStarting, setIsStarting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const inFlightRef = useRef(false);

  const start = useCallback(
    async (next: OAuthProvider): Promise<AuthActionResult> => {
      if (!isRevisedConsentVersion(policyVersion)) {
        return startOAuthSignIn(next);
      }
      setErrorMessage(null);
      setProvider(next);
      return { error: null };
    },
    [policyVersion],
  );

  const setConsent = useCallback((next: ConsentState) => {
    setErrorMessage(null);
    setConsentState(next);
  }, []);

  const close = useCallback(() => {
    if (inFlightRef.current) return;
    setProvider(null);
    setErrorMessage(null);
  }, []);

  const dismissUnderAge = useCallback(() => {
    setConsentState((state) => ({ ...state, ageBand: null }));
  }, []);

  const isComplete = isConsentComplete(consent, policyVersion);

  const submit = useCallback(async () => {
    if (!provider || !isConsentComplete(consent, policyVersion) || inFlightRef.current) return;
    inFlightRef.current = true;
    setIsStarting(true);
    setErrorMessage(null);
    const result = await startOAuthSignIn(provider, {
      pendingConsent: {
        policyVersion,
        agreedAt: now().toISOString(),
        overseasAi: overseasAiChoiceOf(consent),
      },
    });
    inFlightRef.current = false;
    setIsStarting(false);
    if (result.error) setErrorMessage(result.error);
  }, [consent, now, policyVersion, provider]);

  return {
    policyVersion,
    provider,
    consent,
    setConsent,
    isComplete,
    underAge: consent.ageBand === "under_14",
    dismissUnderAge,
    isStarting,
    errorMessage,
    start,
    close,
    submit,
  };
}

export type SignupPreConsent = ReturnType<typeof useSignupPreConsent>;
