import { useId, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { useAuthActions, type OAuthProvider } from "../../features/auth/useAuthActions";
import { useAuth } from "../../features/auth/useAuth";
import { ConsentChecklist } from "../../features/auth/ConsentChecklist";
import { REGISTER_UNDER_AGE_DIALOG_COPY } from "../../features/auth/consentGateCopy";
import {
  buildSignupConsentMetadata,
  EMPTY_CONSENT_STATE,
  isConsentComplete,
  isRevisedConsentVersion,
  overseasAiChoiceOf,
  type ConsentState,
} from "../../features/auth/signupConsent";
import { useConsentPolicyVersion } from "../../features/auth/useConsentPolicyVersion";
import { Button } from "../../shared/ui/button/Button";
import { InputGroup } from "../../shared/ui/input/Input";
import { Logo } from "../../shared/ui/logo/Logo";
import { Modal } from "../../shared/ui/modal/Modal";
import { ModalScope } from "../../shared/ui/modal-scope/ModalScope";
import { NavTabBar } from "../../shared/ui/nav-tab-bar/NavTabBar";
import { Spinner } from "../../shared/ui/spinner/Spinner";

const NAV_TAB_ITEMS = [
  { id: "register", label: "회원가입" },
  { id: "login", label: "로그인" },
];

type RegisterModalState =
  | { kind: "none" }
  | { kind: "completed" }
  | { kind: "email-confirmation" }
  | { kind: "already-registered" };

/**
 * 최소 기술 회원가입 UI (Figma 최종 디자인 아님).
 * 순서: 로고·탭 → 가입 동의(연령 2택 + 동의 행, PRD AUTH-11) → Kakao/Google 소셜 가입 → "또는 이메일로" → 닉네임/이메일/비밀번호 →
 * 오류 → 이메일 가입 제출(정책 2026-12 P1b A안 — 동의를 소셜 버튼 앞에서 받는다).
 * - 개정본(2026-12-30~): 동의가 끝나기 전에는 소셜 버튼도 비활성(`aria-describedby`=안내). 소셜 가입은 동의 내용을 이 탭에 잠시 두고
 *   (`startOAuthSignIn` `pendingConsent`) 복귀 뒤 게이트가 새 계정에 저장한다. 이메일 가입은 `signUp` 메타데이터에 국외 이전(S02)까지 넣는다.
 * - 구버전(2026-10-29): 소셜 버튼은 지금처럼 바로 OAuth로 가고, 동의는 복귀 뒤 게이트에서 받는다.
 * 가입 성공 시에는 즉시 이동하지 않고 완료/이메일 인증 대기 팝업을 띄운 뒤,
 * 팝업의 버튼 클릭 시점에 이동(또는 팝업 닫기만) 처리한다.
 */
export function RegisterPage() {
  const navigate = useNavigate();
  const { signUpWithEmail, signInWithOAuth } = useAuthActions();
  const { setHoldPublicRedirect } = useAuth();

  const [nickname, setNickname] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [pendingProvider, setPendingProvider] = useState<OAuthProvider | null>(null);
  const [modalState, setModalState] = useState<RegisterModalState>({ kind: "none" });
  const [consent, setConsent] = useState<ConsentState>(EMPTY_CONSENT_STATE);
  const consentHintId = useId();
  const consentPolicyVersion = useConsentPolicyVersion();

  const isBusy = isSubmitting || pendingProvider !== null || modalState.kind !== "none";
  const isConsentGiven = isConsentComplete(consent, consentPolicyVersion);
  const revised = isRevisedConsentVersion(consentPolicyVersion);
  // 개정본은 소셜 가입도 동의를 먼저 받는다(A안).
  const isSocialBlocked = revised && !isConsentGiven;

  const handleSignUp = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!isConsentGiven) {
      return;
    }
    setErrorMessage(null);
    setIsSubmitting(true);
    setHoldPublicRedirect(true);
    // 기록 버전은 화면이 보여 준 문서의 버전이다(`useConsentPolicyVersion`).
    const consentMetadata = buildSignupConsentMetadata(
      new Date(),
      "register",
      undefined,
      consentPolicyVersion,
      revised ? overseasAiChoiceOf(consent) : undefined,
    );
    const result = await signUpWithEmail(email, password, nickname, consentMetadata);
    setIsSubmitting(false);
    if (result.alreadyRegistered) {
      setHoldPublicRedirect(false);
      setModalState({ kind: "already-registered" });
      return;
    }
    if (result.error) {
      setHoldPublicRedirect(false);
      setErrorMessage(result.error);
      return;
    }
    if (result.needsEmailConfirmation) {
      setModalState({ kind: "email-confirmation" });
      setHoldPublicRedirect(false);
      return;
    }
    if (result.forcedSignOut) {
      setModalState({ kind: "completed" });
    }
  };

  const handleOAuth = async (provider: OAuthProvider) => {
    setErrorMessage(null);
    setPendingProvider(provider);
    const result = await signInWithOAuth(
      provider,
      revised && isConsentGiven
        ? { policyVersion: consentPolicyVersion, agreedAt: new Date().toISOString(), overseasAi: overseasAiChoiceOf(consent) }
        : undefined,
    );
    setPendingProvider(null);
    if (result.error) {
      setErrorMessage(result.error);
    }
  };

  const handleTabSelect = (id: string) => {
    if (id === "login") {
      void navigate("/login");
    }
  };

  // 팝업은 `ModalScope`의 overlay에 둔다 — 열린 동안 폼이 `inert`이고, 닫히면 팝업을 연 컨트롤(만 14세 미만 선택지 등)로 포커스가 돌아간다.
  const overlay = (
    <>
      {consent.ageBand === "under_14" && modalState.kind === "none" ? (
        <Modal
          icon="warning"
          title={REGISTER_UNDER_AGE_DIALOG_COPY.title}
          description={REGISTER_UNDER_AGE_DIALOG_COPY.description}
          actionLabel={REGISTER_UNDER_AGE_DIALOG_COPY.actionLabel}
          onAction={() => setConsent({ ...consent, ageBand: null })}
        />
      ) : null}

      {modalState.kind === "completed" ? (
        <Modal
          icon="check"
          title="회원가입이 완료 되었습니다"
          description={`안녕하세요, 이제 우리"수풀잉"에서 매일 만나요!`}
          actionLabel="로그인하기"
          onAction={() => {
            setHoldPublicRedirect(false);
            void navigate("/login", { replace: true });
          }}
        />
      ) : null}

      {modalState.kind === "email-confirmation" ? (
        <Modal
          icon="email"
          title="이메일 인증 대기중"
          description="이메일을 확인해 주세요"
          actionLabel="계속하기"
          onAction={() => setModalState({ kind: "none" })}
        />
      ) : null}

      {modalState.kind === "already-registered" ? (
        <Modal
          icon="check"
          title="이미 가입되어 있습니다"
          description="로그인을 해주세요"
          actionLabel="로그인하러 가기"
          onAction={() => void navigate("/login", { replace: true })}
        />
      ) : null}
    </>
  );

  return (
    <ModalScope overlay={overlay}>
      <div className="bg-bg-primary flex min-h-dvh flex-col items-center justify-center gap-6 px-6 py-6">
        <div className="flex flex-col items-center gap-3 text-center">
          <Logo size="large" />
          <h1 className="text-label-primary text-lg font-semibold">수풀잉</h1>
          <p className="text-label-secondary text-sm">
            궁금증이 풀릴 때까지 답해주는 AI 튜터, 수학풀이ing
          </p>
          <NavTabBar items={NAV_TAB_ITEMS} activeId="register" onSelect={handleTabSelect} />
        </div>

        <div className="flex w-full max-w-sm flex-col gap-6">
          <div className="flex flex-col gap-3">
            <ConsentChecklist
              value={consent}
              onChange={setConsent}
              policyVersion={consentPolicyVersion}
              disabled={isBusy}
              hintId={consentHintId}
            />
          </div>

          <div className="flex flex-col gap-2">
            <Button
              variant="social-kakao"
              disabled={isBusy || isSocialBlocked}
              aria-describedby={isSocialBlocked ? consentHintId : undefined}
              onClick={() => void handleOAuth("kakao")}
            >
              카카오로 가입하기
            </Button>
            <Button
              variant="social-google"
              disabled={isBusy || isSocialBlocked}
              aria-describedby={isSocialBlocked ? consentHintId : undefined}
              onClick={() => void handleOAuth("google")}
            >
              Google로 가입하기
            </Button>
          </div>

          <div className="flex items-center gap-2">
            <div className="bg-separator h-px flex-1" />
            <span className="text-label-secondary text-xs">또는 이메일로</span>
            <div className="bg-separator h-px flex-1" />
          </div>

          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => void handleSignUp(event)}
            noValidate
          >
            <InputGroup
              fields={[
                {
                  name: "nickname",
                  type: "text",
                  placeholder: "제가 부를 수 있는 닉네임을 입력해 주세요",
                  value: nickname,
                  onChange: setNickname,
                  autoComplete: "nickname",
                },
              ]}
            />

            <InputGroup
              fields={[
                {
                  name: "email",
                  type: "email",
                  placeholder: "이메일",
                  value: email,
                  onChange: setEmail,
                  autoComplete: "email",
                },
                {
                  name: "password",
                  type: "password",
                  placeholder: "비밀번호",
                  value: password,
                  onChange: setPassword,
                  autoComplete: "new-password",
                },
              ]}
            />

            <div role="alert" aria-live="polite" className="min-h-5 text-sm">
              {errorMessage ? <span className="text-accent-orange">{errorMessage}</span> : null}
            </div>

            <Button
              type="submit"
              variant="primary"
              disabled={isBusy || !isConsentGiven}
              aria-describedby={isConsentGiven ? undefined : consentHintId}
            >
              이메일로 가입하기
            </Button>
          </form>

          {/* 개정본은 수집 항목을 수집·이용 동의 행 설명이 대신한다(이 문장은 소셜 가입 항목과 맞지 않는다 — 구버전 기간 문구는 결정 필요 X-9). */}
          {revised ? null : (
            <p className="text-label-tertiary text-center text-xs">
              가입하면 이메일·닉네임·학년과 동의 기록만 수집해요
            </p>
          )}

          {isBusy && modalState.kind === "none" ? (
            <div className="flex justify-center">
              <Spinner label="처리 중" />
            </div>
          ) : null}
        </div>
      </div>
    </ModalScope>
  );
}
