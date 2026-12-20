import type { CheckoutPreviewOpen, CheckoutPreviewResponse } from "shared-types";
import { APPLE_PAST_DUE_MESSAGE } from "./deriveManageView";

export type SubscribeView =
  | "loading"
  | "error"
  | "unavailable"
  /** 무료 체험·무료 운영 중(정책 2026-12 §5) — 체험을 유지하고 끝난 뒤 신청(신청 UI 없음). */
  | "freeAccessActive"
  /** 만 19세 미만 — 보호자 본인확인 절차 전이라 결제할 수 없음(약관 v1.2 제6조의8 제2항, 2026-12-20). 보호자 폼을 열지 않는다. */
  | "minorUnavailable"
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
    case "free_access_active":
      return "freeAccessActive";
    case "age_declaration_required":
      return "age";
    case "guardian_verification_unavailable":
      return "minorUnavailable";
    case "guardian_consent_required":
      return "guardianForm";
    case "guardian_pending":
      return editingGuardian ? "guardianForm" : "guardianWaiting";
    case null:
      return preview.retry?.available && !usingNewCard ? "retry" : "checkout";
    default:
      // 웹이 모르는 새 blocker(서버가 먼저 배포된 경우)는 신청 UI를 열지 않는다.
      return "unavailable";
  }
}

/**
 * 가운데 정렬로 보여 줄 단계(디자인 사전 검토 "레이아웃": 연령·처리 중·다른 결제사). 대기(5B)는 팝업이고 배경이 5A 페이지라 위쪽 정렬.
 */
export function isCenteredSubscribeView(view: SubscribeView): boolean {
  return view !== "checkout" && view !== "retry" && view !== "guardianForm" && view !== "guardianWaiting";
}

/** 9A Notice(`491:563`) 문구 — iPad 설정 경로. */
const APPLE_MANAGE_PATH = "구독 관리는 iPad 설정 > Apple 계정 > 구독에서 할 수 있어요.";

/**
 * 9A(`491:553`) 다른 결제사 안내 문구. Apple past_due(권한 없음)는 "이용 중"이 사실과 달라 제목을 바꾸고 L1 `:526` 문구를 더한다(DA7-5b).
 * 서버가 상태를 주지 않으면(구 서버) active 문구.
 */
export function otherProviderCopy(otherProvider: CheckoutPreviewOpen["otherProvider"]): {
  title: string;
  lines: readonly string[];
} {
  if (otherProvider?.status === "past_due") {
    return {
      title: "App Store에서 결제한 구독이 있어요",
      lines: [APPLE_PAST_DUE_MESSAGE, APPLE_MANAGE_PATH],
    };
  }
  // L1 §4.4 "이미 다른 결제사로 구독 중이면 구독 신청 버튼 대신 안내"(Figma `491:555`·`491:564`).
  return { title: "App Store에서 결제한 구독이 이용 중이에요", lines: [APPLE_MANAGE_PATH] };
}
