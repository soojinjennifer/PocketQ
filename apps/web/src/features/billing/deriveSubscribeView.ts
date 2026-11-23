import type { CheckoutPreviewResponse } from "shared-types";

export type SubscribeView =
  | "loading"
  | "error"
  | "unavailable"
  | "otherProvider"
  | "alreadySubscribed"
  | "retry"
  | "age"
  | "guardianForm"
  | "guardianWaiting"
  | "checkout";

export interface SubscribeViewInput {
  preview: CheckoutPreviewResponse | null;
  /** 미리보기 조회 실패. */
  failed: boolean;
  /** 대기 화면에서 "정보 수정"을 눌렀다. */
  editingGuardian: boolean;
  /** 재결제 화면에서 "다른 카드 등록하기"를 눌렀다. */
  usingNewCard: boolean;
}

/**
 * 구독 신청 화면 단계(순수 함수). 서버 미리보기의 `available`·`blocker`·`retry`가 기준이고, 화면 상태는 "정보 수정"·"다른 카드"만 더한다.
 * 결제 닫힘이면 unavailable(신청 UI 없음, Q-O1).
 */
export function deriveSubscribeView({
  preview,
  failed,
  editingGuardian,
  usingNewCard,
}: SubscribeViewInput): SubscribeView {
  if (failed) return "error";
  if (!preview) return "loading";
  if (!preview.available) return "unavailable";
  switch (preview.blocker) {
    case "other_provider":
      return "otherProvider";
    case "already_subscribed":
      return "alreadySubscribed";
    case "age_declaration_required":
      return "age";
    case "guardian_consent_required":
      return "guardianForm";
    case "guardian_pending":
      return editingGuardian ? "guardianForm" : "guardianWaiting";
    case null:
      return preview.retry?.available && !usingNewCard ? "retry" : "checkout";
  }
}

/** 가운데 정렬로 보여 줄 단계(디자인 사전 검토 "레이아웃": 연령·대기·처리 중·다른 결제사). */
export function isCenteredSubscribeView(view: SubscribeView): boolean {
  return view !== "checkout" && view !== "retry" && view !== "guardianForm";
}
