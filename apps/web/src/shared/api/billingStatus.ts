import type { BillingNoticeKind, BillingStatusResponse, EntitlementState } from "shared-types";
import { ApiError, parseApiErrorBody } from "./ApiError";
import { buildApiUrl, createTimeoutSignal, fetchWithNetworkError, getAuthHeaders } from "./httpClient";

const ENTITLEMENT_STATES: readonly EntitlementState[] = ["basic_active", "open_promo", "trial", "credit", "expired"];
const NOTICE_KINDS: readonly BillingNoticeKind[] = ["open_promo", "trial", "expired"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isNotice(value: unknown): value is BillingStatusResponse["notice"] {
  if (value === null) return true;
  return (
    isRecord(value) &&
    typeof value["message"] === "string" &&
    (NOTICE_KINDS as readonly unknown[]).includes(value["kind"])
  );
}

/** 화면이 쓰는 필드만 엄격히 확인한다(나머지는 서버 계약 `BillingStatusResponse` 그대로). */
function isBillingStatusResponse(value: unknown): value is BillingStatusResponse {
  return (
    isRecord(value) &&
    (ENTITLEMENT_STATES as readonly unknown[]).includes(value["entitlement"]) &&
    typeof value["canUseAi"] === "boolean" &&
    isNotice(value["notice"])
  );
}

/**
 * `GET /api/billing/status` — 이용 권한 상태와 화면 안내 문구(L1_BILLING §4.1, Phase 1).
 * 문구·날짜는 서버가 KST 기준으로 만들어 내려준다 — 화면은 날짜를 계산하지 않는다.
 */
export async function fetchBillingStatus(): Promise<BillingStatusResponse> {
  const authHeaders = await getAuthHeaders();
  const response = await fetchWithNetworkError(buildApiUrl("/api/billing/status"), {
    method: "GET",
    headers: authHeaders,
    signal: createTimeoutSignal(),
  });

  const body: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    throw parseApiErrorBody(body, response.status, "이용 상태를 불러오지 못했습니다.");
  }

  if (!isBillingStatusResponse(body)) {
    throw new ApiError("internal_error", "이용 상태 응답 형식이 올바르지 않습니다.", response.status);
  }

  return body;
}
