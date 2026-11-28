import { ApiError, parseApiErrorBody } from "./ApiError";
import {
  buildApiUrl,
  createTimeoutSignal,
  fetchWithNetworkError,
  getAuthHeaders,
} from "./httpClient";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isStringOrNull(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

interface BillingJsonRequest<T> {
  path: string;
  method: "GET" | "POST";
  /** POST 본문. JSON으로 보낸다. */
  body?: unknown;
  /**
   * true면 로그인 세션의 `Authorization` 헤더를 붙인다. 보호자 공개 API(토큰 = 권한)는 false —
   * 보호자 기기에 학생 세션이 남아 있어도 보내지 않는다.
   */
  auth: boolean;
  fallbackMessage: string;
  /** 화면이 쓰는 필드만 확인하는 응답 형식 검사. */
  isValid: (value: unknown) => value is T;
  /** 요청 타임아웃(ms). 없으면 기본 30초(`DEFAULT_FETCH_TIMEOUT_MS`). */
  timeoutMs?: number;
}

/**
 * 결제 요청 타임아웃(결제 3-2a T1-c). 서버는 토스 호출을 기다리므로 기본 30초로는 응답 전에 끊긴다.
 * 서버 토스 타임아웃: 발급·승인 65초, 조회 30초.
 * - 첫 결제 확인(checkout confirm): 발급 65 + 승인 65 + 조회 30 = 160초 → 180초
 * - 재결제(retry)·카드 변경 확인·해지 취소(due_now 즉시 갱신): 승인 65 + 조회 30 = 95초(카드 변경은 발급 65 + 저장) → 120초
 */
export const BILLING_CHECKOUT_CONFIRM_TIMEOUT_MS = 180_000;
export const BILLING_CHARGE_TIMEOUT_MS = 120_000;

/**
 * 결제 Phase 2 API 공통 요청(`docs/API_SPEC.md` "결제·구독 Phase 2"). 기존 `billingStatus`·`deleteUnconsentedAccount`와 같은
 * httpClient·`parseApiErrorBody` 패턴이다. 서버 오류는 `ApiError`(details 포함), 연결 실패는 `NetworkError`로 던진다.
 */
export async function requestBillingJson<T>({
  path,
  method,
  body,
  auth,
  fallbackMessage,
  isValid,
  timeoutMs,
}: BillingJsonRequest<T>): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {};
  if (auth) Object.assign(headers, await getAuthHeaders());
  if (body !== undefined) headers["Content-Type"] = "application/json";

  const response = await fetchWithNetworkError(buildApiUrl(path), {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: createTimeoutSignal(timeoutMs),
  });

  const parsed: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    throw parseApiErrorBody(parsed, response.status, fallbackMessage);
  }
  if (!isValid(parsed)) {
    throw new ApiError("internal_error", fallbackMessage, response.status);
  }
  return { status: response.status, data: parsed };
}
