/**
 * 로그인 후 원래 화면으로 돌아가는 경로(결제 Phase 2 F7). **허용 목록: `/billing/`로 시작하는 앱 안 경로만** — 토스 카드 등록창에서
 * 돌아온 복귀 URL(`/billing/checkout/success?checkoutId=…&authKey=…`)이 로그인 때문에 사라지지 않게 쿼리까지 보존한다.
 * 그 밖의 경로는 기존처럼 `getPostAuthDestination` 기준으로 이동한다(열린 리디렉트 방지: 외부 URL·`//`·역슬래시 거부).
 */
const ALLOWED_PREFIX = "/billing/";

export function sanitizeReturnTo(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (!value.startsWith(ALLOWED_PREFIX)) return null;
  const path = value.split(/[?#]/, 1)[0] ?? "";
  if (path.includes("\\") || path.includes("//")) return null;
  return value;
}

/** 라우터 `location.state`에서 returnTo를 꺼낸다. */
export function readReturnToState(state: unknown): string | null {
  if (typeof state !== "object" || state === null || !("returnTo" in state)) return null;
  return sanitizeReturnTo(state.returnTo);
}
