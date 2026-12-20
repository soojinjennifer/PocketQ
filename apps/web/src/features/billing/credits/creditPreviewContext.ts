import { createContext, useContext } from "react";
import type { CreditPreviewHandle } from "./useCreditCheckoutPreview";

/**
 * `CreditsOpenGate`가 불러온 미리보기를 12B 화면이 다시 부르지 않고 그대로 쓰게 한다(한 화면 한 번 조회).
 * 게이트 밖에서 쓰면 null — 화면 훅이 직접 불러온다.
 */
export const CreditPreviewContext = createContext<CreditPreviewHandle | null>(null);

export function useCreditPreviewContext(): CreditPreviewHandle | null {
  return useContext(CreditPreviewContext);
}
