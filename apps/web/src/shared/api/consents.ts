import {
  consentStatusResponseSchema,
  recordConsentsResponseSchema,
  type ConsentEventInputDto,
  type ConsentStatusResponseDto,
  type RecordConsentsResponseDto,
} from "validation";
import { parseApiErrorBody } from "./ApiError";
import { buildApiUrl, createTimeoutSignal, fetchWithNetworkError, getAuthHeaders } from "./httpClient";

/**
 * `POST /api/consents` — 로그인한 본인의 동의를 서버 동의 이력(`consent_events`)에 남긴다. 같은 `idempotencyKey`로 다시 보내면 서버는 한 번만
 * 기록한다(네트워크 오류 뒤 재시도는 같은 키를 쓴다). 실패는 `ApiError`·`NetworkError`로 던진다.
 */
export async function recordConsents(idempotencyKey: string, events: readonly ConsentEventInputDto[]): Promise<RecordConsentsResponseDto> {
  const authHeaders = await getAuthHeaders();
  const response = await fetchWithNetworkError(buildApiUrl("/api/consents"), {
    method: "POST",
    headers: { ...authHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({ idempotencyKey, events }),
    signal: createTimeoutSignal(),
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) throw parseApiErrorBody(body, response.status, "동의 내용을 저장하지 못했습니다.");
  return recordConsentsResponseSchema.parse(body);
}

/**
 * `POST /api/consents/signup-sync` — 서버가 이 계정의 가입 동의(`user_metadata`)를 다시 읽어 개정본(12/30~) 동의를 이력에 남기게 한다.
 * 본문·응답을 쓰지 않는다. 실패해도 화면 흐름을 막지 않도록 호출부가 무시한다.
 */
export async function requestSignupConsentSync(): Promise<void> {
  const authHeaders = await getAuthHeaders();
  const response = await fetchWithNetworkError(buildApiUrl("/api/consents/signup-sync"), {
    method: "POST",
    headers: authHeaders,
    signal: createTimeoutSignal(),
  });
  if (!response.ok) throw parseApiErrorBody(await response.json().catch(() => null), response.status, "동의 이력을 남기지 못했습니다.");
}

/**
 * `GET /api/consents/me` — 로그인한 본인의 동의 유형(국외 이전은 묶음별)마다 마지막 기록. 해외 서버 이용 동의 관리 화면·설정 행이 읽는다.
 * 실패는 `ApiError`·`NetworkError`로 던진다.
 */
export async function fetchMyConsents(): Promise<ConsentStatusResponseDto> {
  const authHeaders = await getAuthHeaders();
  const response = await fetchWithNetworkError(buildApiUrl("/api/consents/me"), {
    method: "GET",
    headers: authHeaders,
    signal: createTimeoutSignal(),
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) throw parseApiErrorBody(body, response.status, "동의 상태를 불러오지 못했습니다.");
  return consentStatusResponseSchema.parse(body);
}
