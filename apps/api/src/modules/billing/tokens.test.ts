import { describe, expect, it } from "vitest";
import { maskCardNumber, maskEmail, maskForLog, maskName, normalizeNameForCompare } from "./maskers";
import { generateCustomerKey, generateLinkToken, generateOrderId, isLinkTokenShape, isValidOrderId, sha256Hex } from "./tokens";

describe("tokens", () => {
  it("링크 토큰은 256비트 base64url(43자), 매번 다르다", () => {
    const a = generateLinkToken();
    const b = generateLinkToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(a, "base64url")).toHaveLength(32); // ≥ 128비트(L1 §4.5)
    expect(a).not.toBe(b);
    expect(isLinkTokenShape(a)).toBe(true);
    expect(isLinkTokenShape("short")).toBe(false);
  });

  it("sha256Hex는 64자 hex이고 원문과 다르다", () => {
    const token = generateLinkToken();
    expect(sha256Hex(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(sha256Hex(token)).toBe(sha256Hex(token));
    expect(sha256Hex(token)).not.toContain(token);
  });

  it("orderId는 토스·DB 규칙(6~64자 영문·숫자·-·_)", () => {
    for (const kind of ["initial", "retry", "renewal"] as const) {
      const id = generateOrderId(kind);
      expect(isValidOrderId(id)).toBe(true);
      expect(id.length).toBeLessThanOrEqual(64);
    }
    expect(generateOrderId("initial")).not.toBe(generateOrderId("initial"));
    expect(isValidOrderId("abc")).toBe(false);
  });

  it("customerKey는 UUID v4", () => {
    expect(generateCustomerKey()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe("maskers", () => {
  it("이름·이메일·카드·로그 마스킹", () => {
    expect(maskName("홍길동")).toBe("홍*동");
    expect(maskName("김철")).toBe("김*");
    expect(maskName("A")).toBe("*");
    expect(maskEmail("parent@example.com")).toBe("pa****@example.com");
    expect(maskEmail("ab@example.com")).toBe("a**@example.com");
    expect(maskEmail("broken")).toBe("***");
    expect(maskCardNumber("43301234****123*")).toBe("****123*");
    expect(maskCardNumber(null)).toBeNull();
    expect(maskForLog("8f14e45f-ceea-467a-9575-6a2b6a3c1b2d")).toBe("8f14****");
  });

  it("이름 대조 정규화: 공백 제거·NFC", () => {
    expect(normalizeNameForCompare(" 김  보호 ")).toBe("김보호");
    expect(normalizeNameForCompare("김보호".normalize("NFD"))).toBe("김보호");
  });
});
