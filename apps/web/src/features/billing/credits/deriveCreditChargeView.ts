import type { CreditCheckoutPreviewResponse } from "shared-types";

/**
 * 12B 화면 단계. 닫혀 있으면(`available:false`) `closed` — 화면은 `CreditsOpenGate`가 NotFound로 바꾼다(D-W1 A안).
 * - minorUnavailable: 만 19세 미만(보호자 본인확인 전·동의 필요·대기) — 안내만, 충전권·동의·버튼은 DOM에 없다.
 * - inProgress: 승인 중인 충전 주문이 있다(`credit_payment_in_progress`).
 * - empty: 열려 있는데 판매 중인 충전권이 없다(임시 — 닫힘 안내와 같은 카드).
 */
export type CreditChargeView =
  | "loading"
  | "error"
  | "closed"
  | "age"
  | "minorUnavailable"
  | "inProgress"
  | "empty"
  | "checkout";

export function deriveCreditChargeView({
  preview,
  failed,
}: {
  preview: CreditCheckoutPreviewResponse | null;
  failed: boolean;
}): CreditChargeView {
  if (failed) return "error";
  if (!preview) return "loading";
  if (!preview.available) return "closed";
  switch (preview.blocker) {
    case "age_declaration_required":
      return "age";
    case "guardian_verification_unavailable":
    case "guardian_consent_required":
    case "guardian_pending":
      return "minorUnavailable";
    case "credit_payment_in_progress":
      return "inProgress";
    case null:
      return preview.packs.length > 0 ? "checkout" : "empty";
  }
}

/** 가운데 정렬 단계(안내·연령·로딩). 충전 화면은 위쪽 정렬. */
export function isCenteredCreditView(view: CreditChargeView): boolean {
  return view !== "checkout";
}
