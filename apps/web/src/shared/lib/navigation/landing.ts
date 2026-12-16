/**
 * 랜딩(`/home.html`, 별도 Vite 엔트리)과 앱(`/`) 사이를 오가는 경로·이동 함수.
 * 랜딩은 React Router 밖의 별도 문서라 `navigate`가 아니라 전체 페이지 이동(`location`)으로 간다.
 */

/** 랜딩 문서 경로. 비로그인 방문자가 `/`로 들어오면 여기로 보낸다. */
export const LANDING_PATH = "/home.html";

/**
 * 앱 안(풀이 화면 로고)에서 랜딩으로 갈 때 붙이는 표식 쿼리 값. 랜딩은 이 표식이 있으면 세션이 있어도
 * 서비스로 되돌려 보내지 않고 랜딩을 그린다(로고 → 랜딩 → 다시 `/`로 튕기는 순환 방지).
 */
export const LANDING_FROM_APP_PARAM = "from";
export const LANDING_FROM_APP_VALUE = "app";

/** 앱에서 랜딩으로 가는 링크 주소(`/home.html?from=app`). */
export const LANDING_FROM_APP_HREF = `${LANDING_PATH}?${LANDING_FROM_APP_PARAM}=${LANDING_FROM_APP_VALUE}`;

/** 쿼리 문자열(`location.search`)이 "앱에서 온 랜딩 방문"인지. */
export function isLandingFromApp(search: string): boolean {
  return new URLSearchParams(search).get(LANDING_FROM_APP_PARAM) === LANDING_FROM_APP_VALUE;
}

const AUTH_CALLBACK_KEYS = ["error", "error_code", "error_description", "access_token", "code"];

/**
 * 주소에 인증 콜백 흔적(OAuth/재설정 링크의 오류·토큰, `type=recovery`)이 있는지. 이런 복귀는 마케팅 랜딩이 아니라
 * 로그인 화면에서 이어가야 하므로(만료된 재설정 링크, 취소한 OAuth 등) 비로그인이어도 `/login`으로 보낸다.
 */
export function hasAuthCallbackParams(search: string, hash: string): boolean {
  const params = [new URLSearchParams(search), new URLSearchParams(hash.replace(/^#/, ""))];
  return params.some(
    (p) => AUTH_CALLBACK_KEYS.some((key) => p.has(key)) || p.get("type") === "recovery",
  );
}

/**
 * 앱이 처음 열린 순간의 주소가 인증 콜백이었는지. Supabase 클라이언트가 세션 처리 후 주소의 hash를 지우므로
 * 모듈을 처음 평가할 때(동기, 클라이언트의 비동기 초기화보다 먼저) 한 번 기록해 둔다.
 */
export const INITIAL_URL_IS_AUTH_CALLBACK =
  typeof window !== "undefined" &&
  hasAuthCallbackParams(window.location.search, window.location.hash);

/** 기록을 남기지 않는 전체 페이지 이동(리다이렉트용 — 뒤로 가기로 리다이렉트 출발점에 갇히지 않게). */
export function replaceLocation(path: string): void {
  window.location.replace(path);
}

/** 기록을 남기는 전체 페이지 이동(사용자가 누른 링크와 같은 동작 — 뒤로 가기로 돌아올 수 있다). */
export function assignLocation(path: string): void {
  window.location.assign(path);
}

interface NavigatorWithStandalone extends Navigator {
  /** iOS Safari 전용 비표준 속성(홈 화면에 추가한 앱으로 실행 중이면 `true`). */
  standalone?: boolean;
}

/**
 * 홈 화면에 설치한 PWA(standalone)로 실행 중인지. 설치 앱은 랜딩을 거치지 않고 로그인 화면으로 바로 간다.
 * `matchMedia`가 없는 환경(일부 테스트 환경)에서는 `false`로 본다.
 */
export function isStandaloneDisplay(): boolean {
  if (typeof window === "undefined") return false;
  const isStandaloneMedia =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(display-mode: standalone)").matches;
  return isStandaloneMedia || (window.navigator as NavigatorWithStandalone).standalone === true;
}
