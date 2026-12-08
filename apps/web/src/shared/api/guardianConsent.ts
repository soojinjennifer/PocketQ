import type {
  GuardianConsentView,
  GuardianDecisionRequest,
  GuardianDecisionResponse,
  GuardianLinkState,
  GuardianRevokeResponse,
} from "shared-types";
import { isRecord, requestBillingJson } from "./billingRequest";

const LINK_STATES: readonly GuardianLinkState[] = [
  "pending",
  "approved",
  "declined",
  "expired",
  "revoked",
];

function isView(value: unknown): value is GuardianConsentView {
  return (
    isRecord(value) &&
    (LINK_STATES as readonly unknown[]).includes(value["state"]) &&
    isRecord(value["plan"]) &&
    typeof value["refundNotice"] === "string" &&
    typeof value["minorContractNotice"] === "string"
  );
}

function isDecision(value: unknown): value is GuardianDecisionResponse {
  return isRecord(value) && (value["state"] === "approved" || value["state"] === "declined");
}

function isRevoke(value: unknown): value is GuardianRevokeResponse {
  return isRecord(value) && value["state"] === "revoked";
}

function tokenPath(token: string, suffix = ""): string {
  return `/api/guardian-consents/${encodeURIComponent(token)}${suffix}`;
}

/**
 * 보호자 공개 API(로그인 없음, 토큰 = 권한, `docs/API_SPEC.md` "보호자 공개 API"). 인증 헤더를 보내지 않는다.
 * 없음 404 `guardian_token_invalid`(결제 닫힘 포함), 만료 410 `guardian_token_expired`.
 */
export async function fetchGuardianConsentView(token: string): Promise<GuardianConsentView> {
  const { data } = await requestBillingJson({
    path: tokenPath(token),
    method: "GET",
    auth: false,
    fallbackMessage: "동의 요청을 불러오지 못했어요.",
    isValid: isView,
  });
  return data;
}

/** 이름 불일치 400(details.remainingAttempts), 5회째 410, 이미 처리 409(details.state). */
export async function decideGuardianConsent(
  token: string,
  body: GuardianDecisionRequest,
): Promise<GuardianDecisionResponse> {
  const { data } = await requestBillingJson({
    path: tokenPath(token, "/decision"),
    method: "POST",
    body,
    auth: false,
    fallbackMessage: "동의 결과를 저장하지 못했어요.",
    isValid: isDecision,
  });
  return data;
}

/** `:token`은 **철회 토큰**(동의 완료 메일 링크, 또는 승인 응답의 revokeToken — 메모리에만 보관). 이미 철회 409, 없음 404. */
export async function revokeGuardianConsent(revokeToken: string): Promise<GuardianRevokeResponse> {
  const { data } = await requestBillingJson({
    path: tokenPath(revokeToken, "/revoke"),
    method: "POST",
    auth: false,
    fallbackMessage: "동의를 철회하지 못했어요.",
    isValid: isRevoke,
  });
  return data;
}
