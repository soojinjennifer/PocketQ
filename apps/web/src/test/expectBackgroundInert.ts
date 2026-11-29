import { expect } from "vitest";

/** 키보드 Tab으로 닿을 수 있는 요소(테스트용 근사 — 실제 브라우저의 표시 여부 판정은 하지 않는다). */
const TABBABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  "iframe",
  '[contenteditable=""]',
  '[contenteditable="true"]',
  "[tabindex]",
].join(",");

const DIALOG_SELECTOR = '[role="dialog"], [role="alertdialog"]';

function describeElement(element: Element): string {
  const label = element.getAttribute("aria-label") ?? element.textContent?.trim().slice(0, 30) ?? "";
  return `<${element.tagName.toLowerCase()}> "${label}"`;
}

/**
 * 모달이 열린 동안의 배경 차단 구조 검증(N-5, 테스트 전용). 문서의 모든 tabbable이 대화상자 안이거나 `[inert]` 안이고,
 * 대화상자 자신은 어떤 `[inert]` 안에도 있지 않아야 한다. 대화상자가 하나도 없으면 실패한다.
 */
export function expectBackgroundInert(root: ParentNode = document): void {
  const dialogs = [...root.querySelectorAll(DIALOG_SELECTOR)];
  expect(dialogs.length, "열린 대화상자가 없습니다").toBeGreaterThan(0);
  for (const dialog of dialogs) {
    expect(dialog.closest("[inert]"), `대화상자 ${describeElement(dialog)}가 inert 안에 있습니다`).toBeNull();
  }

  const escaped = [...root.querySelectorAll(TABBABLE_SELECTOR)].filter((element) => {
    if (element.getAttribute("tabindex") === "-1") return false;
    if (dialogs.some((dialog) => dialog.contains(element))) return false;
    return element.closest("[inert]") === null;
  });
  expect(escaped.map(describeElement), "대화상자 밖인데 inert가 아닌 tabbable").toEqual([]);
}

/** 모달이 없을 때 배경에 `inert`가 남아 있지 않은지 확인한다. */
export function expectNoInert(root: ParentNode = document): void {
  expect(root.querySelector("[inert]")).toBeNull();
}
