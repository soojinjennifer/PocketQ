import { describe, expect, it } from "vitest";
import { evaluateNcpMailerConfig, NCP_MAIL_DEFAULT_API_URL, type NcpMailerConfigInput } from "./ncpMailerConfig";

const VALID: NcpMailerConfigInput = {
  accessKey: "TEST_ACCESS_KEY",
  secretKey: "TEST_SECRET_KEY",
  senderAddress: "no-reply@groundmoyo.com",
  senderName: "",
  apiUrl: "",
};

describe("NCP 메일 설정", () => {
  it("기본값: 발신자 이름 수풀잉, KR 발송 URL, 서명 경로 /api/v1/mails", () => {
    const result = evaluateNcpMailerConfig(VALID);
    expect(result).toEqual({
      ok: true,
      config: {
        accessKey: "TEST_ACCESS_KEY",
        secretKey: "TEST_SECRET_KEY",
        senderAddress: "no-reply@groundmoyo.com",
        senderName: "수풀잉",
        apiUrl: NCP_MAIL_DEFAULT_API_URL,
        signaturePath: "/api/v1/mails",
      },
    });
  });

  it("URL을 바꾸면 서명 경로도 그 URL의 경로·쿼리", () => {
    const result = evaluateNcpMailerConfig({ ...VALID, apiUrl: "https://mail.apigw.example.test/api/v1/mails?lang=ko", senderName: " 수풀잉 알림 " });
    expect(result.ok && result.config.signaturePath).toBe("/api/v1/mails?lang=ko");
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
    [{ apiUrl: "http://mail.apigw.ntruss.com/api/v1/mails" }, "api_url_invalid"],
    [{ apiUrl: "https://user:pw@mail.apigw.ntruss.com/api/v1/mails" }, "api_url_invalid"],
    [{ apiUrl: "not a url" }, "api_url_invalid"],
  ] as const)("%j → %s(키 값 없이 이유만)", (patch, reason) => {
    const result = evaluateNcpMailerConfig({ ...VALID, ...patch });
    expect(result).toEqual({ ok: false, reason });
    expect(JSON.stringify(result)).not.toContain("TEST_SECRET_KEY");
  });

  it("69바이트까지는 허용(한글 23자 = 69바이트)", () => {
    expect(evaluateNcpMailerConfig({ ...VALID, senderName: "가".repeat(23) }).ok).toBe(true);
  });
});
