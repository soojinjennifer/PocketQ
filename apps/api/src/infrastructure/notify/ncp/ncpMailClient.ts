import type { NcpMailerConfig } from "./ncpMailerConfig";
import { createNcpSignature } from "./ncpSignature";

/**
 * NCP Cloud Outbound Mailer 발송 클라이언트(`POST /api/v1/mails`) — Node 내장 fetch만 쓴다(새 의존성 없음).
 * - 헤더: `x-ncp-apigw-timestamp`(ms), `x-ncp-iam-access-key`, `x-ncp-apigw-signature-v2`, `Content-Type: application/json`.
 * - 본문: senderAddress·senderName·title·body·recipients[{address,type:"R"}](이름 없음)·individual·advertising:false(정보성).
 * - 성공 `{ requestId, count }`(발송은 NCP 쪽에서 비동기). 멱등키가 없어 **자동 재시도하지 않는다**(중복 발송 방지).
 * - 타임아웃 10초. 리다이렉트는 따라가지 않는다(`redirect: "error"`). 오류는 NcpMailError(kind·retryable·status·code)로만 던진다. 수신 주소·본문·키·서명·응답 본문은
 *   오류 메시지·로그에 싣지 않는다(code는 숫자 오류 코드일 때만 남긴다).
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

/** 인증(77101)·권한(77201)·상품 미신청(77202)·기본 프로젝트 없음(77301)은 설정 문제 — 다시 시도해도 같다. */
const AUTH_CODES: ReadonlySet<string> = new Set(["77101", "77201", "77202"]);
const CONFIG_CODES: ReadonlySet<string> = new Set(["77301"]);

function isAbortLike(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** 오류 본문에서 숫자 오류 코드만 꺼낸다(`{error:{errorCode}}`·`{errorCode}`·`{code}` 모두 허용). 그 밖의 내용은 버린다. */
export function extractNcpErrorCode(parsed: unknown): string | null {
  const root = asRecord(parsed);
  if (!root) return null;
  const nested = asRecord(root["error"]);
  const candidates = [nested?.["errorCode"], nested?.["code"], root["errorCode"], root["code"]];
  for (const candidate of candidates) {
    const value = typeof candidate === "number" ? String(candidate) : candidate;
    if (typeof value === "string" && /^\d{3,6}$/.test(value)) return value;
  }
  return null;
}

export function classifyNcpFailure(status: number, code: string | null): NcpMailError {
  if (code && AUTH_CODES.has(code)) return new NcpMailError("auth", false, status, code);
  if (code && CONFIG_CODES.has(code)) return new NcpMailError("rejected", false, status, code);
  if (status === 401 || status === 403) return new NcpMailError("auth", false, status, code);
  if (status >= 500) return new NcpMailError("server", true, status, code);
  return new NcpMailError("rejected", false, status, code);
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
        recipients: [{ address: to, type: "R" }],
        individual: true,
        advertising: false,
      };

      let response: Response;
      let text: string;
      try {
        response = await fetchImpl(config.apiUrl, {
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

      if (!response.ok) throw classifyNcpFailure(response.status, parseOk ? extractNcpErrorCode(parsed) : null);

      const result = asRecord(parsed);
      const requestId = result?.["requestId"];
      const count = result?.["count"];
      // 2xx인데 형식이 다르면 발송 여부를 알 수 없다 — 재시도 가능으로 보지 않는다(중복 발송 위험).
      if (!parseOk || typeof requestId !== "string" || requestId === "") throw new NcpMailError("invalid_response", false, response.status, null);
      return { requestId, count: typeof count === "number" ? count : 0 };
    },
  };
}
