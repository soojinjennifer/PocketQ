import {
  overseasSignupChoiceOf,
  type ConsentStatusResponseDto,
  type OverseasTransferBundle,
} from "validation";
import { OVERSEAS_SETTINGS_VALUE } from "./overseasConsentManageCopy";

/**
 * 국외 이전 묶음 하나의 상태(정책 2026-12 P1b).
 * - `agreed`: 마지막 기록이 agree
 * - `not_agreed`: 마지막 기록이 withdraw·decline(또는 가입 때 AI 처리 거부)
 * - `none`: 기록 없음(12/30 전 가입 기존 회원 — 오너 결정 D-1로 막지는 않는다)
 */
export type OverseasBundleState = "agreed" | "not_agreed" | "none";

export type OverseasConsentStatus = Record<OverseasTransferBundle, OverseasBundleState>;

/**
 * 서버 동의 이력(`GET /api/consents/me`)을 먼저 보고, 묶음 기록이 없으면 가입 메타데이터(S02, 서버 동기화 전일 수 있다)를 본다.
 * 서버 AI 게이트(`overseasAiAccess`)와 같은 순서다 — 기록이 이기고, 기록이 없을 때만 가입 메타의 선택을 쓴다.
 */
export function deriveOverseasConsentStatus(
  items: ConsentStatusResponseDto["items"],
  userMetadata: unknown,
): OverseasConsentStatus {
  const signup = overseasSignupChoiceOf(userMetadata);
  const fromEvents = (bundle: OverseasTransferBundle): OverseasBundleState | null => {
    const item = items.find(
      (entry) => entry.consentType === "overseas_transfer" && entry.bundle === bundle,
    );
    if (!item) return null;
    return item.action === "agree" ? "agreed" : "not_agreed";
  };
  const storageFromSignup: OverseasBundleState = signup.storageAgreedAt ? "agreed" : "none";
  const aiFromSignup: OverseasBundleState =
    signup.aiProcessing === "agree"
      ? "agreed"
      : signup.aiProcessing === "decline"
        ? "not_agreed"
        : "none";
  return {
    storage: fromEvents("storage") ?? storageFromSignup,
    ai_processing: fromEvents("ai_processing") ?? aiFromSignup,
  };
}

/** 설정 행 오른쪽 값. AI 미동의가 가장 먼저 알려야 할 상태다(AI 기능이 막힌다). */
export function overseasSettingsValue(status: OverseasConsentStatus): string {
  if (status.ai_processing === "not_agreed") return OVERSEAS_SETTINGS_VALUE.aiNotAgreed;
  if (status.storage === "agreed" && status.ai_processing === "agreed")
    return OVERSEAS_SETTINGS_VALUE.allAgreed;
  return OVERSEAS_SETTINGS_VALUE.needed;
}
