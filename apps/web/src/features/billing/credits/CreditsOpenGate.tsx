import type { ReactNode } from "react";
import { CreditPreviewContext } from "./creditPreviewContext";
import { useCreditCheckoutPreview } from "./useCreditCheckoutPreview";

interface CreditsOpenGateProps {
  /** 충전이 닫혀 있을 때(`available:false`) 대신 그릴 화면 — app이 NotFound 화면을 넘긴다(D-W1 A안, features는 pages를 모른다). */
  fallback: ReactNode;
  children: ReactNode;
}

/**
 * 12B 게이트. 미리보기가 `available:false`면 `fallback`만 그린다 — 크레딧 스위치가 꺼져 있으면 주소를 직접 열어도 없는 페이지와 같다.
 * 불러오는 중·조회 실패는 화면(children)이 로딩·다시 시도 안내를 맡는다(R-5: 닫혀 있어도 잠깐 로딩 뒤 NotFound).
 * 불러온 값은 `CreditPreviewContext`로 화면과 나눈다.
 */
export function CreditsOpenGate({ fallback, children }: CreditsOpenGateProps) {
  const handle = useCreditCheckoutPreview();
  if (handle.state.kind === "ready" && !handle.state.preview.available) return <>{fallback}</>;
  return <CreditPreviewContext.Provider value={handle}>{children}</CreditPreviewContext.Provider>;
}
