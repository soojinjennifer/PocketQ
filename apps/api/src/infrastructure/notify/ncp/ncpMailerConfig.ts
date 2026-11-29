/**
 * NAVER Cloud Platform SENS 메일(v2) 발송 설정(보호자 동의 메일, L1_BILLING Q19).
 * Cloud Outbound Mailer는 2026-09-17 SENS로 통합됐다 — 신규 프로젝트는 `POST /mail/v2/services/{serviceId}/requests`만 쓴다.
 * env 값을 검사해 발송 가능한 설정 또는 닫힘 이유 코드만 돌려준다. 이유 코드에는 키·serviceId 값을 싣지 않는다.
 */

/** API 기준 주소(호스트만, 경로 없음). */
export const NCP_MAIL_DEFAULT_API_BASE_URL = "https://sens.apigw.ntruss.com";
export const NCP_MAIL_DEFAULT_SENDER_NAME = "수풀잉";
/** NCP 문서: senderName 0~69 Byte. */
export const NCP_MAIL_SENDER_NAME_MAX_BYTES = 69;
/** SENS 메일 serviceId(NRN) 형식 — 예: `ncp:mail:kr:123456789012:main`. */
export const NCP_MAIL_SERVICE_ID_PATTERN = /^ncp:mail:[a-z0-9-]+:[0-9]+:[A-Za-z0-9._-]+$/;

export interface NcpMailerConfigInput {
  accessKey: string;
  secretKey: string;
  senderAddress: string;
  senderName: string;
  /** SENS 콘솔 프로젝트의 메일 serviceId(비밀 아님). */
  serviceId: string;
  /** API 기준 주소(`https://호스트`). 비우면 기본값. */
  apiBaseUrl: string;
  /** 옛 `NCP_MAIL_API_URL`(Cloud Outbound Mailer 발송 URL). 비어 있지 않으면 설정 오류로 닫는다(옛 주소로 나가지 않게). */
  legacyApiUrl: string;
}

export interface NcpMailerConfig {
  accessKey: string;
  secretKey: string;
  senderAddress: string;
  senderName: string;
  serviceId: string;
  /** 발송 요청 전체 URL(https) — `{base}/mail/v2/services/{serviceId}/requests`. */
  requestUrl: string;
  /** 서명 대상 URI(도메인 제외) — 요청 URL의 경로와 같은 문자열(serviceId 인코딩 없음). */
  signaturePath: string;
}

export type NcpMailerConfigInvalidReason =
  | "access_key_missing"
  | "secret_key_missing"
  | "sender_address_missing"
  | "sender_address_invalid"
  | "sender_name_invalid"
  | "service_id_missing"
  | "service_id_invalid"
  | "api_url_legacy"
  | "api_url_invalid";

export type NcpMailerConfigResult = { ok: true; config: NcpMailerConfig } | { ok: false; reason: NcpMailerConfigInvalidReason };

const EMAIL_SHAPE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;

/** 문서 예시대로 serviceId를 인코딩하지 않는다 — 요청 URL과 서명 경로에 같은 문자열을 쓴다(D3). */
export function ncpMailRequestPath(serviceId: string): string {
  return `/mail/v2/services/${serviceId}/requests`;
}

export function evaluateNcpMailerConfig(input: NcpMailerConfigInput): NcpMailerConfigResult {
  const accessKey = input.accessKey.trim();
  const secretKey = input.secretKey.trim();
  const senderAddress = input.senderAddress.trim();
  const senderName = input.senderName.trim() === "" ? NCP_MAIL_DEFAULT_SENDER_NAME : input.senderName.trim();
  const serviceId = input.serviceId.trim();
  const rawBase = input.apiBaseUrl.trim() === "" ? NCP_MAIL_DEFAULT_API_BASE_URL : input.apiBaseUrl.trim();

  if (accessKey === "") return { ok: false, reason: "access_key_missing" };
  if (secretKey === "") return { ok: false, reason: "secret_key_missing" };
  if (senderAddress === "") return { ok: false, reason: "sender_address_missing" };
  if (!EMAIL_SHAPE.test(senderAddress)) return { ok: false, reason: "sender_address_invalid" };
  if (Buffer.byteLength(senderName, "utf8") > NCP_MAIL_SENDER_NAME_MAX_BYTES || /[\r\n]/.test(senderName)) {
    return { ok: false, reason: "sender_name_invalid" };
  }
  if (serviceId === "") return { ok: false, reason: "service_id_missing" };
  if (!NCP_MAIL_SERVICE_ID_PATTERN.test(serviceId)) return { ok: false, reason: "service_id_invalid" };
  if (input.legacyApiUrl.trim() !== "") return { ok: false, reason: "api_url_legacy" };

  let base: URL;
  try {
    base = new URL(rawBase);
  } catch {
    return { ok: false, reason: "api_url_invalid" };
  }
  // 기준 주소는 호스트만 — 경로·쿼리·해시·자격증명이 붙었거나 https가 아니면 닫는다(옛 전체 URL을 잘못 옮긴 경우 포함).
  if (
    base.protocol !== "https:" ||
    base.username !== "" ||
    base.password !== "" ||
    base.pathname !== "/" ||
    base.search !== "" ||
    base.hash !== "" ||
    /[?#]/.test(rawBase)
  ) {
    return { ok: false, reason: "api_url_invalid" };
  }

  const signaturePath = ncpMailRequestPath(serviceId);
  return {
    ok: true,
    config: {
      accessKey,
      secretKey,
      senderAddress,
      senderName,
      serviceId,
      requestUrl: `${base.origin}${signaturePath}`,
      signaturePath,
    },
  };
}
