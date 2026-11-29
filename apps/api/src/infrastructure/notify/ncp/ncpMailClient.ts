import type { NcpMailerConfig } from "./ncpMailerConfig";
import { createNcpSignature } from "./ncpSignature";

/**
 * NCP SENS 메일 v2 발송 클라이언트(`POST /mail/v2/services/{serviceId}/requests`) — Node 내장 fetch만 쓴다(새 의존성 없음).
 * (옛 Cloud Outbound Mailer `POST /api/v1/mails`는 2026-09-17 SENS로 통합 — 지원하지 않는다.)
 * - 헤더: `x-ncp-apigw-timestamp`(ms), `x-ncp-iam-access-key`, `x-ncp-apigw-signature-v2`, `Content-Type: application/json`.
 * - 본문: senderAddress·senderName·title·body·recipients[{address,type:"TO"}](이름 없음)·individual·advertising:false(정보성).
 * - 성공 202 `{ requestId, requestCount, createDateTime }`(발송은 NCP 쪽에서 비동기). 멱등키가 없어 **자동 재시도하지 않는다**(중복 발송 방지).
 * - 타임아웃 10초. 리다이렉트는 따라가지 않는다(`redirect: "error"`). 오류는 NcpMailError(kind·retryable·status·code)로만 던진다. 수신 주소·본문·키·서명·응답 본문
 *   (message·detail·fieldErrors)은 오류 메시지·로그에 싣지 않는다(code는 `error.errorCode`가 영문/숫자 코드 형식일 때만 남긴다).
 */

export const NCP_MAIL_TIMEOUT_MS = 10_000;

export type NcpMailErrorKind = "timeout" | "network" | "server" | "rejected" | "auth" | "invalid_response";

export class NcpMailError extends Error {
  constructor(
    readonly kind: NcpMailErrorKind,
    readonly retryable: boolean,
    readonly status: number | null,
    readonly code: string | null,
  ) {
    super(`NCP 메일 발송 실패(${kind}${status !== null ? ` ${status}` : ""}${code ? ` ${code}` : ""})`);
    this.name = "NcpMailError";
  }
}

export interface NcpMail {
  to: string;
  title: string;
  /** HTML 본문. */
  body: string;
}

export interface NcpMailSendResult {
  requestId: string;
  count: number;
}

export interface NcpMailClient {
  send(mail: NcpMail): Promise<NcpMailSendResult>;
}

export type NcpFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface NcpMailClientOptions {
  config: NcpMailerConfig;
  fetchImpl?: NcpFetch;
  nowMs?: () => number;
  timeoutMs?: number;
}

/** 다시 시도해도 같은 설정 문제(키·서명·serviceId 권한). */
const AUTH_CODES: ReadonlySet<string> = new Set(["Unauthorized", "Forbidden"]);
/** 설정 문제(serviceId·경로 틀림) 또는 월 한도 초과 — 다시 시도해도 같다. */
const REJECTED_CODES: ReadonlySet<string> = new Set(["NotFound", "ResourceQuotaExceeded"]);
/** 빈도 제한 — 잠시 뒤면 될 수 있다(자동 재시도는 하지 않는다). */
const THROTTLE_CODES: ReadonlySet<string> = new Set(["ThrottlingExceeded"]);

const ALPHA_CODE = /^[A-Za-z][A-Za-z0-9]{1,63}$/;
const NUMERIC_CODE = /^\d{1,10}$/;

function isAbortLike(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/**
 * 오류 본문 `{"error":{"errorCode","message","detail?","fieldErrors?"}}`에서 `error.errorCode`만 꺼낸다(영문 코드 또는 숫자).
 * message·detail·fieldErrors(수신 주소가 담길 수 있음)와 다른 위치의 코드는 버린다.
 */
export function extractNcpErrorCode(parsed: unknown): string | null {
  const candidate = asRecord(asRecord(parsed)?.["error"])?.["errorCode"];
  const value = typeof candidate === "number" && Number.isSafeInteger(candidate) && candidate >= 0 ? String(candidate) : candidate;
  if (typeof value !== "string") return null;
  return ALPHA_CODE.test(value) || NUMERIC_CODE.test(value) ? value : null;
}

/** 문서 오류 표(D7): 401/403 auth, 404·월 한도 rejected, 빈도 제한·5xx server(재시도 가능), 그 밖 4xx rejected. */
export function classifyNcpFailure(status: number, code: string | null): NcpMailError {
  if ((code !== null && AUTH_CODES.has(code)) || status === 401 || status === 403) return new NcpMailError("auth", false, status, code);
  if ((code !== null && REJECTED_CODES.has(code)) || status === 404) return new NcpMailError("rejected", false, status, code);
  if ((code !== null && THROTTLE_CODES.has(code)) || status === 429) return new NcpMailError("server", true, status, code);
  if (status >= 500) return new NcpMailError("server", true, status, code);
  return new NcpMailError("rejected", false, status, code);
}

/** 업체가 우리 키(또는 그 일부)를 코드 자리에 되돌려 보내는 경우까지 막는다 — 키와 겹치는 코드는 버린다(짧은 코드는 우연 일치라 둔다). */
function dropIfKeyLike(code: string | null, config: NcpMailerConfig): string | null {
  if (code === null) return null;
  for (const key of [config.accessKey, config.secretKey]) {
    if (key !== "" && (code.includes(key) || (code.length >= 8 && key.includes(code)))) return null;
  }
  return code;
}

export function createNcpMailClient({ config, fetchImpl = fetch, nowMs = Date.now, timeoutMs = NCP_MAIL_TIMEOUT_MS }: NcpMailClientOptions): NcpMailClient {
  return {
    async send({ to, title, body }) {
      const timestamp = String(nowMs());
      const signature = createNcpSignature({
        method: "POST",
        path: config.signaturePath,
        timestamp,
        accessKey: config.accessKey,
        secretKey: config.secretKey,
      });
      const payload = {
        senderAddress: config.senderAddress,
        senderName: config.senderName,
        title,
        body,
        recipients: [{ address: to, type: "TO" }],
        individual: true,
        advertising: false,
      };

      let response: Response;
      let text: string;
      try {
        response = await fetchImpl(config.requestUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-ncp-apigw-timestamp": timestamp,
            "x-ncp-iam-access-key": config.accessKey,
            "x-ncp-apigw-signature-v2": signature,
          },
          body: JSON.stringify(payload),
          // 리다이렉트를 따라가면 인증 헤더·본문(수신 주소·링크)이 다른 주소로 다시 나간다 — 따라가지 않고 network 실패로 본다.
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
        });
        text = await response.text();
      } catch (error) {
        throw isAbortLike(error) ? new NcpMailError("timeout", true, null, null) : new NcpMailError("network", true, null, null);
      }

      let parsed: unknown = null;
      let parseOk = true;
      try {
        parsed = text.trim() === "" ? null : JSON.parse(text);
      } catch {
        parseOk = false;
      }

      if (!response.ok) throw classifyNcpFailure(response.status, parseOk ? dropIfKeyLike(extractNcpErrorCode(parsed), config) : null);

      const result = asRecord(parsed);
      const requestId = result?.["requestId"];
      const count = result?.["requestCount"];
      // 2xx인데 형식이 다르면 발송 여부를 알 수 없다 — 재시도 가능으로 보지 않는다(중복 발송 위험).
      if (!parseOk || typeof requestId !== "string" || requestId === "") throw new NcpMailError("invalid_response", false, response.status, null);
      return { requestId, count: typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? count : 0 };
    },
  };
}
