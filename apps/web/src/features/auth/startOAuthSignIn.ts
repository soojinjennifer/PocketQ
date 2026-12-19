import { supabase } from "../../shared/lib/supabase/client";
import { clearPendingSignupConsent, savePendingSignupConsent, type PendingSignupConsent } from "./pendingSignupConsent";

export type OAuthProvider = "kakao" | "google";

export interface AuthActionResult {
  error: string | null;
}

/**
 * 소셜 로그인(Supabase OAuth)을 시작한다. 라우터에 의존하지 않는 순수 함수라서 `useAuthActions`(앱, `/login`)와
 * 라우터가 없는 랜딩(`/home.html`)이 같은 흐름을 공유한다.
 *
 * 성공하면 브라우저가 Provider로 리다이렉트된다. 복귀 주소는 서비스 루트(`window.location.origin` = `/`)이고,
 * 거기서 인덱스 라우트가 인증 상태를 확인해 목적지(`getPostAuthDestination`)로 이동시킨다(별도 콜백 라우트 없음).
 *
 * `pendingConsent`(개정본 A안 — 소셜 버튼 앞에서 받은 가입 동의)를 넘기면 이동 전에 `sessionStorage`에 둔다. 복귀 뒤 가입 동의 게이트가
 * 새 계정에 저장한다(`pendingSignupConsent.ts`). 시작이 실패하면 지운다. 넘기지 않으면 남아 있던 사전 동의도 지운다(`/login` 소셜 등).
 */
export async function startOAuthSignIn(
  provider: OAuthProvider,
  options: { pendingConsent?: PendingSignupConsent } = {},
): Promise<AuthActionResult> {
  if (options.pendingConsent) {
    savePendingSignupConsent(options.pendingConsent);
  } else {
    clearPendingSignupConsent();
  }
  const { error } = await supabase.auth.signInWithOAuth({
    provider,
    options: { redirectTo: window.location.origin },
  });
  if (error) {
    clearPendingSignupConsent();
    return { error: error.message };
  }
  return { error: null };
}
