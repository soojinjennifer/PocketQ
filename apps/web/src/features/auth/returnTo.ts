/**
 * 로그인 후 원래 화면으로 돌아가는 경로(결제 Phase 2 F7). **허용 목록: `/billing/`로 시작하는 앱 안 경로만** — 토스 카드 등록창에서
 * 돌아온 복귀 URL(`/billing/checkout/success?checkoutId=…&authKey=…`)이 로그인 때문에 사라지지 않게 쿼리까지 보존한다.
 * 그 밖의 경로는 기존처럼 `getPostAuthDestination` 기준으로 이동한다(열린 리디렉트 방지: 외부 URL·`//`·역슬래시 거부).
 */
const ALLOWED_PREFIX = "/billing/";
/** 정확히 이 경로(쿼리 허용)만 추가로 허용한다 — 12/22 안내 메일의 국외 이전 동의 링크(로그인 뒤 동의 화면으로 돌아온다). */
const ALLOWED_EXACT_PATHS: readonly string[] = ["/consent/overseas"];

export function sanitizeReturnTo(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const exactPath = value.split(/[?#]/, 1)[0] ?? "";
  if (!value.startsWith(ALLOWED_PREFIX) && !ALLOWED_EXACT_PATHS.includes(exactPath)) return null;
  const path = value.split(/[?#]/, 1)[0] ?? "";
  if (path.includes("\\") || path.includes("//")) return null;
  return value;
}

/** 라우터 `location.state`에서 returnTo를 꺼낸다. */
export function readReturnToState(state: unknown): string | null {
  if (typeof state !== "object" || state === null || !("returnTo" in state)) return null;
  return sanitizeReturnTo(state.returnTo);
}
