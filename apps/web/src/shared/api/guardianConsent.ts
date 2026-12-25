import type {
  GuardianConsentView,
  GuardianDecisionRequest,
  GuardianDecisionResponse,
  GuardianIdentityCompleteResponse,
  GuardianIdentityStartResponse,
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

/** 구독 동의는 `plan`, 충전 동의(scope "credit_packs")는 `credit`이 있어야 화면을 그릴 수 있다. */
function hasTerms(value: Record<string, unknown>): boolean {
  if (value["scope"] !== "credit_packs") return isRecord(value["plan"]);
  const credit = value["credit"];
  return (
    isRecord(credit) &&
    ["amount", "totalCredits", "bonusCredits", "creditsPerProblem", "wonPerProblem"].every((key) => typeof credit[key] === "number")
  );
}

function isView(value: unknown): value is GuardianConsentView {
  return (
    isRecord(value) &&
    (LINK_STATES as readonly unknown[]).includes(value["state"]) &&
    hasTerms(value) &&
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

function isIdentityStart(value: unknown): value is GuardianIdentityStartResponse {
  return (
    isRecord(value) &&
    typeof value["identityVerificationId"] === "string" &&
    typeof value["storeId"] === "string" &&
    typeof value["channelKey"] === "string"
  );
}

function isIdentityComplete(value: unknown): value is GuardianIdentityCompleteResponse {
  return isRecord(value) && value["verified"] === true;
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

/** 보호자 본인인증 시작 — 서버가 id를 만든다. 하루 5회 초과 429, 이미 확인 409(`details.reason: "identity_already_verified"`), 닫힘 503. */
export async function startGuardianIdentity(token: string): Promise<GuardianIdentityStartResponse> {
  const { data } = await requestBillingJson({
    path: tokenPath(token, "/identity-verification"),
    method: "POST",
    auth: false,
    fallbackMessage: "본인확인을 시작하지 못했어요.",
    isValid: isIdentityStart,
  });
  return data;
}

/** 보호자 본인인증 결과 확인(서버가 포트원에 다시 조회). 동의 토큰 없이 id만 쓴다 — 휴대폰은 다른 주소로 돌아온다. */
export async function completeGuardianIdentity(identityVerificationId: string): Promise<GuardianIdentityCompleteResponse> {
  const { data } = await requestBillingJson({
    path: `/api/guardian-identity-verifications/${encodeURIComponent(identityVerificationId)}/complete`,
    method: "POST",
    auth: false,
    fallbackMessage: "본인확인 결과를 확인하지 못했어요.",
    isValid: isIdentityComplete,
  });
  return data;
}
