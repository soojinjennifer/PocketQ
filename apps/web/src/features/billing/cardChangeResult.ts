/** 카드 변경 결과를 `/billing/manage`로 넘기는 router state(8E/8F 모달). 새로고침 시 다시 뜨지 않게 모달을 닫을 때 비운다. */
export type CardChangeOutcome = "succeeded" | "failed";

export interface CardChangeLocationState {
  cardChange: CardChangeOutcome;
}

export function readCardChangeOutcome(state: unknown): CardChangeOutcome | null {
  if (typeof state !== "object" || state === null) return null;
  const value = (state as { cardChange?: unknown }).cardChange;
  return value === "succeeded" || value === "failed" ? value : null;
}
