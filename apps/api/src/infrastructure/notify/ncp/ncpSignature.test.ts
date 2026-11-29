import { describe, expect, it } from "vitest";
import { createNcpSignature, ncpSignatureMessage } from "./ncpSignature";

/**
 * known-answer: 기대값은 구현 코드가 아니라 OpenSSL로 따로 계산해 고정했다.
 *   printf 'POST /api/v1/mails\n1700000000000\nTESTACCESSKEY0000001' | openssl dgst -sha256 -hmac 'TESTSECRETKEY000000000000000000001' -binary | base64
 *   printf 'POST /api/v1/mails?x=1\n1764400000123\nAK_SAMPLE' | openssl dgst -sha256 -hmac 'SK_SAMPLE_SECRET' -binary | base64
 * (테스트 전용 값 — 실제 키 아님)
 */
describe("NCP 서명 v2", () => {
  it("문서 형식: `METHOD URI\\ntimestamp\\naccessKey`", () => {
    expect(ncpSignatureMessage("POST", "/api/v1/mails", "1700000000000", "AK")).toBe("POST /api/v1/mails\n1700000000000\nAK");
  });

  it("known-answer 1 (발송 경로)", () => {
    expect(
      createNcpSignature({
        method: "POST",
        path: "/api/v1/mails",
        timestamp: "1700000000000",
        accessKey: "TESTACCESSKEY0000001",
        secretKey: "TESTSECRETKEY000000000000000000001",
      }),
    ).toBe("EnfXidtj9q9mYEfl6iin2aNOmzZIGChbgKZEAznpS+I=");
  });

  it("known-answer 2 (쿼리 포함 URI)", () => {
    expect(
      createNcpSignature({ method: "POST", path: "/api/v1/mails?x=1", timestamp: "1764400000123", accessKey: "AK_SAMPLE", secretKey: "SK_SAMPLE_SECRET" }),
    ).toBe("J8SBgcLI0ctrL7KYJywKeiJLYLozY6dNFLsAhdJGvh8=");
  });
});
