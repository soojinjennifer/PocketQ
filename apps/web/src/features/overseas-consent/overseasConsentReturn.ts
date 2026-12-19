/**
 * `/consent/overseas`에서 돌아갈 곳(디자인 P3-4). 쿼리 `returnTo`로 넘기고 **허용 목록의 정확한 경로만** 받는다(열린 리디렉트 방지 —
 * 외부 URL·쿼리·다른 경로는 버리고 기본값 마이페이지). 쿼리로 넘겨 로그인 왕복(`ProtectedRoute` returnTo)에도 남는다.
 */
export const OVERSEAS_CONSENT_PATH = "/consent/overseas";

export const OVERSEAS_CONSENT_MANAGE_RETURN = "/settings/overseas-consent";
/**
 * 풀이 화면 403 팝업에서 왔을 때 돌아갈 곳. `/consent/overseas`는 풀이 화면의 `ProblemInputProvider` 밖이라 이동하면 입력 상태가 사라진다 —
 * `/solve/landscape`로 돌아가면 가드가 `/camera`로 보내므로 두 풀이 화면 모두 새 문제 입력(`/solve/pencilcanvas`)으로 돌아간다.
 */
export const OVERSEAS_CONSENT_SOLVE_RETURN = "/solve/pencilcanvas";

const RETURN_LABEL: Record<string, string> = {
  [OVERSEAS_CONSENT_MANAGE_RETURN]: "해외 서버 이용 동의",
  [OVERSEAS_CONSENT_SOLVE_RETURN]: "문제 풀기",
};

export interface OverseasConsentReturn {
  to: string;
  /** 헤더 뒤로 가기·결과 버튼·"나중에" 라벨에 쓰는 화면 이름. */
  label: string;
}

const DEFAULT_RETURN: OverseasConsentReturn = { to: "/mypage", label: "마이페이지" };

/** 동의 화면 주소(돌아갈 곳 포함). */
export function overseasConsentHref(returnTo: string): string {
  return `${OVERSEAS_CONSENT_PATH}?${new URLSearchParams({ returnTo }).toString()}`;
}

/** 쿼리 문자열(`location.search`)에서 돌아갈 곳을 읽는다. 허용 목록 밖이면 마이페이지. */
export function readOverseasConsentReturn(search: string): OverseasConsentReturn {
  const returnTo = new URLSearchParams(search).get("returnTo");
  // 일반 객체 조회는 `constructor`·`__proto__` 같은 프로토타입 키도 통과시키므로 자기 속성만 본다(stage QA 2026-12-20).
  const label = returnTo !== null && Object.hasOwn(RETURN_LABEL, returnTo) ? RETURN_LABEL[returnTo] : undefined;
  return returnTo !== null && label !== undefined ? { to: returnTo, label } : DEFAULT_RETURN;
}
