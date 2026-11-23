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
}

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
}: BillingJsonRequest<T>): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {};
  if (auth) Object.assign(headers, await getAuthHeaders());
  if (body !== undefined) headers["Content-Type"] = "application/json";

  const response = await fetchWithNetworkError(buildApiUrl(path), {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: createTimeoutSignal(),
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
