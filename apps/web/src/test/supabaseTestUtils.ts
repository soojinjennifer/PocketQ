import type { AuthChangeEvent, Session, User } from "@supabase/supabase-js";
import { buildSignupConsentMetadata } from "../features/auth/signupConsent";

export type AuthStateListener = (
  event: AuthChangeEvent,
  session: Session | null,
) => void | Promise<void>;

/**
 * 가입 동의를 마친 사용자의 동의 기록(PRD AUTH-11) — 개정본(`2026-12-30`)에 동의한 가입자. `createFakeSession`이 기본으로
 * `user_metadata`에 합친다 — 그래야 기존 테스트의 보호 화면이 가입 동의 게이트에 막히지 않는다(R1). 개정본 동의라 고지 팝업도
 * 뜨지 않는다(D16).
 */
export const CONSENTED_METADATA = buildSignupConsentMetadata(
  new Date("2026-10-26T00:00:00.000Z"),
  "register",
  undefined,
  "2026-12-30",
);

/**
 * 개정 전 버전(`2026-10-29`)에 동의한 기존 회원(이력 배열 없음). 시각과 관계없이 게이트를 보지 않고(일괄 재동의 폐지),
 * 고지 기간에는 고지 팝업을 본다. 세션은 `createPreRevisionSession`으로 만든다(`createFakeSession`은 최신 이력을 합친다).
 */
export const PRE_REVISION_CONSENTED_METADATA = {
  age14_confirmed_at: "2026-11-01T00:00:00.000Z",
  terms_agreed_at: "2026-11-01T00:00:00.000Z",
  privacy_agreed_at: "2026-11-01T00:00:00.000Z",
  consent_policy_version: "2026-10-29",
};

function buildSession(user: User): Session {
  return {
    access_token: "test-access-token",
    refresh_token: "test-refresh-token",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    token_type: "bearer",
    user,
  };
}

function buildUser(overrides: Partial<User>, userMetadata: User["user_metadata"]): User {
  return {
    id: "test-user-id",
    app_metadata: {},
    aud: "authenticated",
    created_at: new Date().toISOString(),
    email: "student@example.com",
    ...overrides,
    user_metadata: userMetadata,
  };
}

/**
 * 테스트용 가짜 Supabase 세션/사용자를 만든다. 가입 동의를 마친 사용자다 — `overrides.user_metadata`는
 * `CONSENTED_METADATA` 위에 합쳐진다(같은 키를 넘기면 그 값이 이긴다).
 */
export function createFakeSession(overrides: Partial<User> = {}): Session {
  return buildSession(buildUser(overrides, { ...CONSENTED_METADATA, ...overrides.user_metadata }));
}

/** 가입 동의 기록이 없는 사용자(가입 동의 게이트 테스트용). `overrides.user_metadata`는 그대로 쓴다. */
export function createUnconsentedSession(overrides: Partial<User> = {}): Session {
  return buildSession(buildUser(overrides, { ...overrides.user_metadata }));
}

/** 개정 전 버전(`2026-10-29`)에 동의한 기존 회원(이력 배열 없음). `overrides.user_metadata`는 그 위에 합쳐진다. */
export function createPreRevisionSession(overrides: Partial<User> = {}): Session {
  return buildSession(buildUser(overrides, { ...PRE_REVISION_CONSENTED_METADATA, ...overrides.user_metadata }));
}
