import { describe, expect, it } from "vitest";
import { evaluateNcpMailerConfig, NCP_MAIL_DEFAULT_API_BASE_URL, type NcpMailerConfigInput } from "./ncpMailerConfig";

const SERVICE_ID = "ncp:mail:kr:123456789012:main";

const VALID: NcpMailerConfigInput = {
  accessKey: "TEST_ACCESS_KEY",
  secretKey: "TEST_SECRET_KEY",
  senderAddress: "no-reply@groundmoyo.com",
  senderName: "",
  serviceId: SERVICE_ID,
  apiBaseUrl: "",
  legacyApiUrl: "",
};

describe("NCP 메일 설정(SENS 메일 v2)", () => {
  it("기본값: 발신자 이름 수풀잉, SENS 호스트, 경로 /mail/v2/services/{serviceId}/requests(serviceId 인코딩 없음, 서명 경로와 같은 문자열)", () => {
    const result = evaluateNcpMailerConfig(VALID);
    expect(NCP_MAIL_DEFAULT_API_BASE_URL).toBe("https://sens.apigw.ntruss.com");
    expect(result).toEqual({
      ok: true,
      config: {
        accessKey: "TEST_ACCESS_KEY",
        secretKey: "TEST_SECRET_KEY",
        senderAddress: "no-reply@groundmoyo.com",
        senderName: "수풀잉",
        serviceId: SERVICE_ID,
        requestUrl: `https://sens.apigw.ntruss.com/mail/v2/services/${SERVICE_ID}/requests`,
        signaturePath: `/mail/v2/services/${SERVICE_ID}/requests`,
      },
    });
    expect(result.ok && result.config.requestUrl.endsWith(result.config.signaturePath)).toBe(true);
  });

  it("기준 주소를 바꾸면 그 호스트로(끝 슬래시 허용), serviceId·발신자 이름은 앞뒤 공백 제거", () => {
    const result = evaluateNcpMailerConfig({ ...VALID, apiBaseUrl: "https://sens.apigw.example.test/", serviceId: ` ${SERVICE_ID} `, senderName: " 수풀잉 알림 " });
    expect(result.ok && result.config.requestUrl).toBe(`https://sens.apigw.example.test/mail/v2/services/${SERVICE_ID}/requests`);
    expect(result.ok && result.config.signaturePath).toBe(`/mail/v2/services/${SERVICE_ID}/requests`);
    expect(result.ok && result.config.senderName).toBe("수풀잉 알림");
  });

  it.each([
    [{ accessKey: " " }, "access_key_missing"],
    [{ secretKey: "" }, "secret_key_missing"],
    [{ senderAddress: "" }, "sender_address_missing"],
    [{ senderAddress: "no-reply" }, "sender_address_invalid"],
    [{ senderAddress: "a b@groundmoyo.com" }, "sender_address_invalid"],
    [{ senderName: "가".repeat(24) }, "sender_name_invalid"],
    [{ senderName: "수풀잉\r\nBcc: x" }, "sender_name_invalid"],
    [{ serviceId: "" }, "service_id_missing"],
    [{ serviceId: "  " }, "service_id_missing"],
    [{ serviceId: "mail-0f1e2d3c-UUID" }, "service_id_invalid"],
    [{ serviceId: "ncp:sms:kr:123456789012:main" }, "service_id_invalid"],
    [{ serviceId: "ncp:mail:kr:abc:main" }, "service_id_invalid"],
    [{ serviceId: "ncp%3Amail%3Akr%3A123456789012%3Amain" }, "service_id_invalid"],
    [{ serviceId: `${SERVICE_ID}/../x` }, "service_id_invalid"],
    [{ serviceId: `${SERVICE_ID}?x=1` }, "service_id_invalid"],
    [{ legacyApiUrl: "https://mail.apigw.ntruss.com/api/v1/mails" }, "api_url_legacy"],
    [{ legacyApiUrl: "https://sens.apigw.ntruss.com" }, "api_url_legacy"],
    [{ apiBaseUrl: "http://sens.apigw.ntruss.com" }, "api_url_invalid"],
    [{ apiBaseUrl: "https://user:pw@sens.apigw.ntruss.com" }, "api_url_invalid"],
    [{ apiBaseUrl: "https://mail.apigw.ntruss.com/api/v1/mails" }, "api_url_invalid"],
    [{ apiBaseUrl: "https://sens.apigw.ntruss.com/mail/v2" }, "api_url_invalid"],
    [{ apiBaseUrl: "https://sens.apigw.ntruss.com?x=1" }, "api_url_invalid"],
    [{ apiBaseUrl: "https://sens.apigw.ntruss.com/?" }, "api_url_invalid"],
    [{ apiBaseUrl: "https://sens.apigw.ntruss.com#x" }, "api_url_invalid"],
    [{ apiBaseUrl: "not a url" }, "api_url_invalid"],
  ] as const)("%j → %s(키·serviceId 값 없이 이유만)", (patch, reason) => {
    const result = evaluateNcpMailerConfig({ ...VALID, ...patch });
    expect(result).toEqual({ ok: false, reason });
    const text = JSON.stringify(result);
    for (const value of ["TEST_SECRET_KEY", "TEST_ACCESS_KEY", "123456789012", "mail-0f1e2d3c"]) expect(text).not.toContain(value);
  });

  it("빈 옛 NCP_MAIL_API_URL(공백만)은 설정 안 함으로 본다", () => {
    expect(evaluateNcpMailerConfig({ ...VALID, legacyApiUrl: "  " }).ok).toBe(true);
  });

  it("69바이트까지는 허용(한글 23자 = 69바이트)", () => {
    expect(evaluateNcpMailerConfig({ ...VALID, senderName: "가".repeat(23) }).ok).toBe(true);
  });
});
