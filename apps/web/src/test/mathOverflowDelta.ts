/**
 * 긴 블록 수식 가로 넘침 수정(2026-11-19, `docs/FIGURES_WORKFLOW_STATE.md` §8.21) — 승인된 클래스 토큰 추가만
 * **변경 전 DOM 기준값**에 적용한다(`stage5OneLineDelta.ts`·`historyPanelOpaqueDelta.ts`와 같은 방식).
 *
 * 기준값 파일은 고치지 않고, 비교 직전에 기준값 HTML의 대상 노드에만 승인 토큰을 더한다. 그 밖의 태그·속성·텍스트·
 * class 토큰은 여전히 같아야 한다.
 *
 * 대상 노드:
 * 1. `.katex-display`의 부모 `span`(`shared/lib/katex/renderMathText` 블록 수식 래퍼) — 원래 class 없음.
 * 2. `aria-live="polite"`이면서 class에 `overflow-y-auto`가 있는 `div`(`features/ai-solution/ResultPanelBody`).
 *
 * 두 종류를 합쳐 대상이 0개면 조용히 넘어가지 않고 예외를 던진다(기준값이 바뀌어 delta가 헛도는 것을 막는다).
 */
const DELTA = {
  blockMathWrapper: ["block", "max-w-full", "overflow-x-auto", "overflow-y-hidden", "overscroll-x-contain"],
  body: ["overflow-x-hidden", "wrap-break-word"],
} as const;

export function applyMathOverflowDelta(html: string): string {
  const template = document.createElement("template");
  template.innerHTML = html;
  const wrappers = [...template.content.querySelectorAll(".katex-display")]
    .map((display) => display.parentElement)
    .filter((parent): parent is HTMLElement => parent?.tagName === "SPAN");
  const bodies = [...template.content.querySelectorAll('div[aria-live="polite"]')].filter((element) =>
    element.classList.contains("overflow-y-auto"),
  );
  if (wrappers.length + bodies.length === 0) {
    throw new Error("mathOverflowDelta: 대상 노드가 0개다");
  }
  for (const wrapper of wrappers) wrapper.classList.add(...DELTA.blockMathWrapper);
  for (const body of bodies) body.classList.add(...DELTA.body);
  return template.innerHTML;
}

/** 기준값 HTML에 이 delta의 대상이 될 수 있는 표지(블록 수식·본문 스크롤 영역)가 있는지 — 없으면 delta를 적용하지 않는다. */
export function hasMathOverflowTarget(html: string): boolean {
  return html.includes("katex-display") || html.includes('aria-live="polite"');
}
