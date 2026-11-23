/**
 * 키보드 포커스 링 — `Button`·`FilterPill`의 `FOCUS_STYLE`과 같은 값(결제 Phase 2 신규 shared/ui가 공유한다).
 * 기존 컴포넌트의 지역 상수는 이번에 바꾸지 않는다(DOM 불변).
 */
export const FOCUS_RING =
  "outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2";

/** 목록 행처럼 링이 옆 행과 겹치지 않게 offset 없이 그리는 변형(`MenuRow`, 디자인 사전 검토 사양). */
export const FOCUS_RING_INSET = "outline-none focus-visible:ring-2 focus-visible:ring-brand";
