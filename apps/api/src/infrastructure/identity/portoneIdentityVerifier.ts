import { normalizeNameForCompare } from "../../modules/billing/maskers";
import {
  IdentityVerificationError,
  isAdultInKst,
  type IdentityVerificationResult,
  type IdentityVerifier,
} from "./identityVerifier";

/**
 * 포트원(PortOne) V2 본인인증 단건 조회 어댑터(채널: KG이니시스 통합인증 — 휴대폰 본인확인·간편인증, 2026-12-24 오너 결정 D1).
 * `GET https://api.portone.io/identity-verifications/{identityVerificationId}?storeId=…`, 헤더 `Authorization: PortOne <API_SECRET>`.
 * 응답 `status`가 "VERIFIED"일 때만 확인으로 본다("READY"·"FAILED"는 미확인). `verifiedCustomer.birthDate`(YYYY-MM-DD)로 성년 여부만 계산하고
 * `verifiedCustomer.name`은 기대한 이름과 비교만 한다(결과에는 같은지 여부만). 전화번호·CI·DI는 읽지 않는다. 어느 것도 저장하지 않는다.
 *
 * **실제 응답으로 확인 필요(결정 필요)** — 아래 네 가지는 포트원 V2 API 문서만 보고 정했다. KG이니시스 통합인증 테스트 채널의 실 응답을 받으면 다시 맞춘다:
 *   1. 채널 키 위치 `channel.key`(본인인증 응답에 채널 정보가 이 모양으로 오는지),
 *   2. 생년월일 형식 `verifiedCustomer.birthDate` = "YYYY-MM-DD"(다른 형식이면 `isAdult`가 null — 성년 판정 불가),
 *   3. 조회 쿼리 `?storeId=…`(단건 조회에 storeId 쿼리가 필요한지/허용되는지),
 *   4. 이름 위치 `verifiedCustomer.name`(없으면 `nameMatches`가 null — 호출자가 거절한다).
 *
 * - 시크릿은 헤더로만 나간다. 오류 메시지·로그에 시크릿·응답 본문을 싣지 않는다.
 * - 리다이렉트를 따라가지 않는다. 타임아웃 10초. 자동 재시도 없음(조회라 호출자가 다시 불러도 안전하다).
 * - 응답의 id가 요청 id와 다르거나, 응답 채널 키가 설정한 채널 키와 다르면 미확인으로 본다.
 * - 채널 키를 설정했는데 응답에 `channel.key`가 없으면(모양이 예상과 다름) 확인하지 않고 `invalid_response`로 거절한다(fail closed).
 */

export const PORTONE_API_BASE_URL = "https://api.portone.io";
export const PORTONE_TIMEOUT_MS = 10_000;

/** 포트원 본인인증 id로 받을 수 있는 문자(경로에 넣기 전 검사). */
const IDENTITY_VERIFICATION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export type PortoneFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface PortoneIdentityVerifierOptions {
  apiSecret: string;
  storeId: string;
  /** KG이니시스 통합인증 채널 키(포트원 콘솔의 본인인증 채널). 비우면 채널 비교를 하지 않는다. */
  channelKey: string;
  fetchImpl?: PortoneFetch;
  clock?: () => Date;
  baseUrl?: string;
  timeoutMs?: number;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function isAbortLike(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

const NOT_VERIFIED: IdentityVerificationResult = { verified: false, referenceId: null, isAdult: null, nameMatches: null };

/** 이름 비교: 공백·유니코드 조합 차이와 영문 대소문자를 무시한다. 응답에 이름이 없으면 null. */
function matchesName(verifiedName: unknown, expectedName: string): boolean | null {
  if (typeof verifiedName !== "string") return null;
  const actual = normalizeNameForCompare(verifiedName).toUpperCase();
  if (actual === "") return null;
  return actual === normalizeNameForCompare(expectedName).toUpperCase();
}

export function createPortoneIdentityVerifier({
  apiSecret,
  storeId,
  channelKey,
  fetchImpl = fetch,
  clock = () => new Date(),
  baseUrl = PORTONE_API_BASE_URL,
  timeoutMs = PORTONE_TIMEOUT_MS,
}: PortoneIdentityVerifierOptions): IdentityVerifier {
  return {
    async verify(identityVerificationId, expectedName) {
      if (apiSecret.trim() === "" || storeId.trim() === "") throw new IdentityVerificationError("not_configured");
      if (!IDENTITY_VERIFICATION_ID_PATTERN.test(identityVerificationId)) throw new IdentityVerificationError("invalid_id");

      // 실 응답 확인 필요(위 3번): storeId 쿼리.
      const url = `${baseUrl}/identity-verifications/${encodeURIComponent(identityVerificationId)}?storeId=${encodeURIComponent(storeId.trim())}`;
      let response: Response;
      let text: string;
      try {
        response = await fetchImpl(url, {
          method: "GET",
          headers: { Authorization: `PortOne ${apiSecret.trim()}`, Accept: "application/json" },
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
        });
        text = await response.text();
      } catch (error) {
        throw new IdentityVerificationError(isAbortLike(error) ? "timeout" : "network");
      }

      if (response.status === 404) throw new IdentityVerificationError("not_found", 404);
      if (response.status === 401 || response.status === 403) throw new IdentityVerificationError("auth", response.status);
      if (!response.ok) throw new IdentityVerificationError("provider", response.status);

      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new IdentityVerificationError("invalid_response", response.status);
      }
      const body = asRecord(parsed);
      if (!body || typeof body["status"] !== "string") throw new IdentityVerificationError("invalid_response", response.status);
      if (body["status"] !== "VERIFIED") return NOT_VERIFIED;
      if (body["id"] !== identityVerificationId) return NOT_VERIFIED;

      // 실 응답 모양 확인 필요(위 1번): 채널 키를 설정했으면 응답에 반드시 있어야 한다 — 없으면 다른 채널의 인증일 수 있어 거절한다.
      const configuredChannelKey = channelKey.trim();
      if (configuredChannelKey !== "") {
        const responseChannelKey = asRecord(body["channel"])?.["key"];
        if (typeof responseChannelKey !== "string" || responseChannelKey === "") throw new IdentityVerificationError("invalid_response", response.status);
        if (responseChannelKey !== configuredChannelKey) return NOT_VERIFIED;
      }

      // 실 응답 형식 확인 필요(위 2번): "YYYY-MM-DD"가 아니면 isAdult는 null.
      const customer = asRecord(body["verifiedCustomer"]);
      const birthDate = customer?.["birthDate"];
      return {
        verified: true,
        referenceId: identityVerificationId,
        isAdult: typeof birthDate === "string" ? isAdultInKst(birthDate, clock()) : null,
        nameMatches: matchesName(customer?.["name"], expectedName),
      };
    },
  };
}
