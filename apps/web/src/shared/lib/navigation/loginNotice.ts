/**
 * `/login`에 한 번 보일 안내. 계정 삭제(설정 탈퇴·해외 서버 저장 철회·개정본 가입 게이트 "동의하지 않고 나가기") 뒤 로그인 화면이
 * "계정이 삭제됐어요"를 한 번 보인다(정책 2026-12 P1b, 디자인 P2-2). 여러 feature(`overseas-consent`·`auth`)가 함께 써서 shared에 둔다.
 *
 * 전달은 두 갈래다.
 * - 라우터 state(`ACCOUNT_DELETED_LOGIN_STATE`): 삭제한 쪽이 `navigate("/login", { state })`로 넘긴다.
 * - 한 번짜리 표시(`markLoginNotice`): 로그아웃(`SIGNED_OUT`)으로 보호 라우트(`ProtectedRoute`)가 state 없이 `/login`으로 먼저 보내거나
 *   우리 이동 뒤에 다시 보내 state가 사라져도 안내가 남게, 로그아웃 **전에** 표시해 둔다. 로그인 화면이 보이면 지운다.
 */
export type LoginNotice = "account-deleted";

export interface LoginNoticeState {
  notice: LoginNotice;
}

export const ACCOUNT_DELETED_LOGIN_STATE: LoginNoticeState = { notice: "account-deleted" };

let pendingNotice: LoginNotice | null = null;

/** 다음 로그인 화면에 보일 안내를 표시한다(로그아웃 전에 부른다). */
export function markLoginNotice(notice: LoginNotice): void {
  pendingNotice = notice;
}

/** 표시를 지운다(로그인 화면이 안내를 띄운 뒤). */
export function clearLoginNotice(): void {
  pendingNotice = null;
}

/** 라우터 state 또는 한 번짜리 표시에서 로그인 화면 안내를 꺼낸다(지우지 않는다). 없으면 null. */
export function readLoginNotice(state: unknown): LoginNotice | null {
  if (
    typeof state === "object" &&
    state !== null &&
    "notice" in state &&
    state.notice === "account-deleted"
  ) {
    return "account-deleted";
  }
  return pendingNotice;
}
