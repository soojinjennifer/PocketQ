/**
 * NAVER Cloud Platform Cloud Outbound Mailer 설정(보호자 동의 메일, L1_BILLING Q19).
 * env 값을 검사해 발송 가능한 설정 또는 닫힘 이유 코드만 돌려준다. 이유 코드에는 키 값을 싣지 않는다.
 */

export const NCP_MAIL_DEFAULT_API_URL = "https://mail.apigw.ntruss.com/api/v1/mails";
export const NCP_MAIL_DEFAULT_SENDER_NAME = "수풀잉";
/** NCP 문서: senderName 0~69 Byte. */
export const NCP_MAIL_SENDER_NAME_MAX_BYTES = 69;

export interface NcpMailerConfigInput {
  accessKey: string;
  secretKey: string;
  senderAddress: string;
  senderName: string;
  apiUrl: string;
}

export interface NcpMailerConfig {
  accessKey: string;
  secretKey: string;
  senderAddress: string;
  senderName: string;
  /** 발송 API 전체 URL(https). */
  apiUrl: string;
  /** 서명 대상 URI(도메인 제외, 쿼리 포함) — 예: `/api/v1/mails`. */
  signaturePath: string;
}

export type NcpMailerConfigInvalidReason =
  | "access_key_missing"
  | "secret_key_missing"
  | "sender_address_missing"
  | "sender_address_invalid"
  | "sender_name_invalid"
  | "api_url_invalid";

export type NcpMailerConfigResult = { ok: true; config: NcpMailerConfig } | { ok: false; reason: NcpMailerConfigInvalidReason };

const EMAIL_SHAPE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;

export function evaluateNcpMailerConfig(input: NcpMailerConfigInput): NcpMailerConfigResult {
  const accessKey = input.accessKey.trim();
  const secretKey = input.secretKey.trim();
  const senderAddress = input.senderAddress.trim();
  const senderName = input.senderName.trim() === "" ? NCP_MAIL_DEFAULT_SENDER_NAME : input.senderName.trim();
  const rawUrl = input.apiUrl.trim() === "" ? NCP_MAIL_DEFAULT_API_URL : input.apiUrl.trim();

  if (accessKey === "") return { ok: false, reason: "access_key_missing" };
  if (secretKey === "") return { ok: false, reason: "secret_key_missing" };
  if (senderAddress === "") return { ok: false, reason: "sender_address_missing" };
  if (!EMAIL_SHAPE.test(senderAddress)) return { ok: false, reason: "sender_address_invalid" };
  if (Buffer.byteLength(senderName, "utf8") > NCP_MAIL_SENDER_NAME_MAX_BYTES || /[\r\n]/.test(senderName)) {
    return { ok: false, reason: "sender_name_invalid" };
  }

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "api_url_invalid" };
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.hash !== "") {
    return { ok: false, reason: "api_url_invalid" };
  }

  return {
    ok: true,
    config: {
      accessKey,
      secretKey,
      senderAddress,
      senderName,
      apiUrl: url.toString(),
      signaturePath: `${url.pathname}${url.search}`,
    },
  };
}
